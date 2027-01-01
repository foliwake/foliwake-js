// The terminal questions of `create`'s connect step and of `site create|link`: which server, and which site.
import type { Readable, Writable } from 'node:stream';

import { isCancel, select, text } from '@clack/prompts';
import { CREATED_SITE_ID_RULE, createdSiteIdProblem } from '@foliwake/core-contract';

export interface PromptStreams {
  input: Readable;
  output: Writable;
}

/** A server to offer: signed in to, signed out of, or Foliwake Cloud. */
export interface ServerEntry {
  origin: string;
  signedIn: boolean;
  /** The signed-in account's e-mail address, when known. */
  account: string | null;
  isDefault: boolean;
  /** Shown instead of the origin (Foliwake Cloud: "Foliwake Cloud (cloud)"). */
  title?: string;
}

export interface ServerQuestion {
  message?: string;
  /** Offer "Another server…", an address to type. */
  allowOther?: boolean;
  /** The server chosen in advance (default: the first); null: none. */
  chosen?: string | null;
  /** When no server is chosen in advance: "Another server…" is, instead of "Not now". */
  wantsServer?: boolean;
}

const OTHER = '\0other';
const NOT_NOW = '\0no';

/** A server in a list: its title or origin, then its account and "default", or "sign in". */
export function serverChoiceLabel(server: ServerEntry): string {
  const signedNotes = [server.account, server.isDefault ? 'default' : null].filter(Boolean).join(' · ');
  const notes = server.signedIn ? signedNotes : 'sign in';
  const name = server.title ?? server.origin;
  return notes ? `${name} — ${notes}` : name;
}

function addressCheck(origin: (typed: string) => string) {
  return (value: string | undefined): string | undefined => {
    if (!value) return 'Give the server address, e.g. https://foliwake.example';
    try {
      origin(value);
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  };
}

async function askAddress(io: PromptStreams, origin: (typed: string) => string): Promise<string | null> {
  const typed = await text({
    ...io,
    message: 'Server address',
    placeholder: 'https://foliwake.example',
    validate: addressCheck(origin),
  });
  return isCancel(typed) ? null : origin(typed);
}

/**
 * Which server: each as listed (signed in to, or "sign in"), "Another server…" (an address) and "Not now". Null: not now, or cancelled. `origin` checks an address.
 */
export async function askServer(
  io: PromptStreams,
  servers: readonly ServerEntry[],
  origin: (typed: string) => string,
  question: ServerQuestion = {},
): Promise<string | null> {
  const { message = 'Connect to a Foliwake server?', allowOther = true, wantsServer = false } = question;
  const { chosen = servers[0]?.origin ?? null } = question;
  const options = servers.map((server) => ({
    value: server.origin,
    label: serverChoiceLabel(server),
  }));
  if (allowOther) options.push({ value: OTHER, label: 'Another server…' });
  options.push({ value: NOT_NOW, label: 'Not now' });
  const initialValue = chosen ?? (wantsServer && allowOther ? OTHER : NOT_NOW);
  const choice = await select<string>({ ...io, message, initialValue, options });
  if (isCancel(choice) || choice === NOT_NOW) return null;
  if (choice !== OTHER) return choice;
  return askAddress(io, origin);
}

/** "Create a new site": named by the folder's id when a server accepts it, else the id is asked next. */
function createOption(site: string): { value: string; label: string; hint?: string } {
  if (createdSiteIdProblem(site) === null) return { value: 'create', label: `Create a new site "${site}"` };
  return { value: 'create', label: 'Create a new site', hint: `"${site}" does not fit a site id; you choose one next` };
}

/** After the server is chosen and signed in to: a new site (admins only), an existing one, or not now. */
export async function askConnect(
  io: PromptStreams,
  { server, site, mayCreate, sites }: { server: string; site: string; mayCreate: boolean; sites: readonly string[] },
): Promise<{ create: string } | { link: string } | null> {
  const options: Array<{ value: string; label: string; hint?: string }> = [];
  // A site with the folder's id may be this project's or another one: that is for the person to say.
  const isTaken = sites.includes(site);
  if (isTaken) options.push({ value: 'own', label: `Link the existing site "${site}"` });
  if (mayCreate)
    options.push(isTaken ? { value: 'create', label: 'Create a site with another id' } : createOption(site));
  if (sites.length > (isTaken ? 1 : 0))
    options.push({ value: 'link', label: 'Link an existing site', hint: `${sites.length} you may develop` });
  options.push({ value: 'no', label: 'Not now' });
  const message = isTaken ? `There is a site "${site}" on ${server} already` : `Site on ${server}`;
  const initialValue = isTaken ? 'no' : options[0].value;
  const choice = await select<string>({ ...io, message, initialValue, options });
  if (isCancel(choice) || choice === 'no') return null;
  if (choice === 'create') return { create: site };
  if (choice === 'own') return { link: site };
  const sitesList = sites.map((id) => ({ value: id, label: id }));
  const picked = await select<string>({ ...io, message: 'Which site?', options: sitesList });
  return isCancel(picked) ? null : { link: picked };
}

export interface NewSiteId {
  /** The folder's id, and why a new site cannot have it. */
  rejected: string;
  why: string;
  suggestion: string;
  taken: readonly string[];
}

/** The id to create a site with, when it cannot have the folder's (Enter takes the suggestion); null: cancelled. */
export async function askNewSiteId(io: PromptStreams, question: NewSiteId): Promise<string | null> {
  const { rejected, why, suggestion, taken } = question;
  const problem = (id: string) => (taken.includes(id) ? `There is a site "${id}" already.` : createdSiteIdProblem(id));
  const typed = await text({
    ...io,
    message: `Id of the new site ("${rejected}" ${why}). ${CREATED_SITE_ID_RULE}`,
    placeholder: suggestion,
    defaultValue: suggestion,
    validate: (value) => (value ? (problem(value) ?? undefined) : undefined),
  });
  if (isCancel(typed)) return null;
  return typed || suggestion;
}
