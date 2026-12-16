// create-foliwake: what a run is asked to do, its defaults and the name rules.
import path from 'node:path';

import { CREATED_SITE_ID_MAX } from '@foliwake/core-contract';
import { SITE_ID } from '@foliwake/site-check/formats/constants';

export const TEMPLATES = ['minimal', 'examples'] as const;
export type TemplateName = (typeof TEMPLATES)[number];

/** A template that comes with this package; any other name is a demo of the showroom (demo.ts). */
export const isBuiltIn = (template: string): template is TemplateName =>
  (TEMPLATES as readonly string[]).includes(template);

export const DEFAULT_FOLDER = 'foliwake-site';
export const DEFAULT_TEMPLATE: TemplateName = 'minimal';

/** What to do with a folder that already has files: remove them (.git kept), or add next to them. */
export type ExistingFiles = 'clear' | 'keep';

/** The command line, as given: undefined means "not given" (asked in a terminal, else the default). */
export interface CreateRequest {
  folder?: string | undefined;
  /** A built-in template, or the name of a demo in the showroom (downloaded). */
  template?: string | undefined;
  /** The site id on a Foliwake server; "" means none. */
  site?: string | undefined;
  /**
   * The site id (given, else made from the folder name) must be one a server can create: `foliwake create`
   * before it offers to create the site. A folder name that does not fit is asked about in a terminal (a valid
   * id suggested) and refused otherwise, before anything is written.
   */
  newSite?: boolean | undefined;
  git?: boolean | undefined;
  /** Add Storybook for the blocks (starters/storybook/); asked in a terminal, else no. */
  storybook?: boolean | undefined;
  /** Install the npm packages (only Storybook has any); asked in a terminal after Storybook, else no. */
  install?: boolean | undefined;
  /** Add React support: a React block and the vendored React (starters/react/); asked in a terminal, else no. */
  react?: boolean | undefined;
  existing?: ExistingFiles | undefined;
  interactive?: boolean | undefined;
}

/** Every answer a run needs, after flags, prompts and defaults. */
export interface CreateAnswers {
  folder: string;
  template: string;
  siteId: string | null;
  git: boolean;
  storybook: boolean;
  install: boolean;
  react: boolean;
  existing: ExistingFiles | null;
}
/** Refused input; nothing was written. */
export class CreateUsageError extends Error {}

/** A prompt was cancelled (Ctrl+C or Escape); nothing was written. */
export class CreateCancelled extends Error {
  constructor() {
    super('Operation cancelled. Nothing was created.');
  }
}

/** Why a site id is not valid, or null. */
export function siteIdProblem(value: string): string | null {
  return SITE_ID.test(value)
    ? null
    : `"${value}" is not a site id: 1–40 lowercase letters, digits and "-", starting with a letter or digit.`;
}

/** The longest run of whole words (joined by "-") that fits the limit; the first word cut when it alone is longer. */
function wordsWithin(words: readonly string[], max: number): string {
  let kept = words[0].slice(0, max);
  for (const word of words.slice(1)) {
    if (kept.length + 1 + word.length > max) break;
    kept = `${kept}-${word}`;
  }
  return kept;
}

/**
 * A valid id for a new site (the engine's rule, from @foliwake/core-contract), made from a name: lowercase, letters
 * and digits, starting with a letter, cut at a hyphen to at most CREATED_SITE_ID_MAX characters
 * (`foli-test1-site` → `foli-test1`). "site" when nothing is left.
 */
export function suggestSiteId(name: string): string {
  const words = slug(name, Infinity).replace(/^[^a-z]+/, '').split('-').filter(Boolean);
  if (words.length === 0) return 'site';
  return wordsWithin(words, CREATED_SITE_ID_MAX);
}

/** The names a template may have, as the source of a regular expression; a demo's folder follows the same rule. */
export const TEMPLATE_NAME = '[a-z0-9][a-z0-9-]{0,39}';

/** Why a value cannot name a template at all, or null. Whether a demo has that name is known after the download. */
export function templateProblem(value: string): string | null {
  return new RegExp(`^${TEMPLATE_NAME}$`).test(value)
    ? null
    : `Unknown template ${JSON.stringify(value)}: use ${TEMPLATES.join(', ')} or the name of a demo.`;
}

/** The options of the starters have no meaning for a demo: the refusal, or null. */
export function demoFlagProblem(request: CreateRequest): string | null {
  const { template } = request;
  if (template === undefined || isBuiltIn(template)) return null;
  const flag = (['react', 'storybook', 'install'] as const).find((name) => request[name] === true);
  if (!flag) return null;
  return `--${flag} is for the built-in templates (${TEMPLATES.join(', ')}); the demo "${template}" comes as it is.`;
}

export function folderProblem(value: string): string | null {
  if (value.trim() === '') return 'Give a folder name.';
  if (value.includes('\0')) return 'A folder name cannot contain a NUL character.';
  return null;
}

/** A lowercase slug of a folder name, for the package name and the local site id. */
function slug(name: string, max: number): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

/** The id of the site in the local configuration: the given site id, else one made from the folder name. */
export function localSiteId(siteId: string | null, target: string): string {
  if (siteId) return siteId;
  const made = slug(path.basename(target), 40);
  return made === '' ? 'site' : made;
}

/** The package.json name for the project (npm rules: lowercase, URL-safe). */
export function packageName(target: string): string {
  const made = slug(path.basename(target), 214);
  return made === '' ? DEFAULT_FOLDER : made;
}
