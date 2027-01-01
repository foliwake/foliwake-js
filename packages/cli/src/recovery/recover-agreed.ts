// `operation recover` brings nothing live that nobody agreed to. The first request agrees to nothing: `liveWrites: []`.
// Where nothing may go live it does all the work, unasked. Else the server refuses it before anything is touched
// (RECOVERY_NOT_CONFIRMED); then the list is read and shown, and a yes sends exactly its IDs. When another change
// stopped meanwhile the server refuses again, and so it is asked again.
import type { Recovery, SiteStatus } from '../core-types.js';
import type { CoreFailure } from '../remote/core-failure.js';
import type { LiveWrite } from '../render/live-writes.js';

const OPEN: ReadonlySet<string> = new Set(['commit_pending', 'commit_unknown']);
/** Kinds that never move live: a preview, and the refresh that recovery itself queues. */
const NOT_LIVE: ReadonlySet<string> = new Set(['preview', 'recovery_purge']);

/** The changes that recovery may bring live now. */
export const mayGoLive = ({ operations }: SiteStatus): LiveWrite[] =>
  operations.filter(({ state, kind }) => OPEN.has(state) && !NOT_LIVE.has(kind));

/** What may go live; `unread`: why it could not be read. */
export type LiveList = { writes: LiveWrite[]; status: SiteStatus } | { unread: string };

export interface RecoveryPorts {
  /** `liveWrites` undefined: whatever is open may go live. */
  recover: (liveWrites: string[] | undefined) => Promise<Recovery>;
  status: () => Promise<SiteStatus>;
  /** Shows the list and asks; `isAgain`: it was agreed to a list before this one. False: a person said no. */
  agree: (list: LiveList, isAgain: boolean) => Promise<boolean>;
  /** The list has a change that `named` leaves out. */
  refuseUnnamed: (list: LiveList) => never;
  failureOf: (error: unknown) => Promise<CoreFailure>;
  /** The server does not know `liveWrites`: said before the request goes without it. */
  tellOlder: () => void;
  /** The server does not know `liveWrites`, and so cannot keep to the named changes. */
  refuseOlder: () => never;
  /** Removes the state lock of a process that is gone; null: not asked for. */
  breakLock: (() => Promise<void>) | null;
}

export interface RecoveryLimits {
  /** The only changes that may go live, as `--allow-live` or `--input` name them; undefined: not limited. */
  named: readonly string[] | undefined;
  /** The input has fields of `--input` that a server may refuse as well. */
  hasOtherFields: boolean;
}

const idsOf = (writes: readonly LiveWrite[]): string[] => writes.map((write) => write.operation_id);

/** Exactly what a server says that does not know `liveWrites`, when nothing else is wrong with the input. */
function isUnknownKey({ coreError: { code, fields = [] } }: CoreFailure): boolean {
  const [field] = fields;
  return (
    code === 'INVALID_INPUT' && fields.length === 1 && field?.path === '' && field.message === 'holds an unknown key'
  );
}

/** Null: a person said no. */
export async function recoverAgreed(ports: RecoveryPorts, limits: RecoveryLimits): Promise<Recovery | null> {
  const { named, hasOtherFields } = limits;
  /** What the next request agrees to; undefined: to whatever is open. */
  let confirmed: string[] | undefined = [];
  let isAgain = false;

  async function readList(): Promise<LiveList> {
    try {
      const status = await ports.status();
      return { writes: mayGoLive(status), status };
    } catch (error) {
      const { code, message } = (await ports.failureOf(error)).coreError;
      return { unread: `${code}: ${message}` };
    }
  }

  /** What a yes to the list agrees to. */
  const consentTo = (list: LiveList): string[] | undefined =>
    'writes' in list ? idsOf(list.writes) : named && [...named];

  /** Whether a yes agrees to more than the last request did; else the server would only refuse again. */
  function isMore(consent: string[] | undefined): boolean {
    if (confirmed === undefined) return false;
    const known = new Set(confirmed);
    return consent === undefined || consent.some((id) => !known.has(id));
  }

  function refuseUnnamed(list: LiveList): void {
    if (named === undefined || 'unread' in list) return;
    if (idsOf(list.writes).some((id) => !named.includes(id))) ports.refuseUnnamed(list);
  }

  async function agree(list: LiveList): Promise<boolean> {
    if (!(await ports.agree(list, isAgain))) return false;
    isAgain = true;
    confirmed = consentTo(list);
    return true;
  }

  /** The lock goes after the yes, so that a no changes nothing; a list that cannot be read is asked about later. */
  async function breakLock(remove: () => Promise<void>): Promise<boolean> {
    const list = await readList();
    refuseUnnamed(list);
    if ('writes' in list && isMore(consentTo(list)) && !(await agree(list))) return false;
    await remove();
    return true;
  }

  /** After RECOVERY_NOT_CONFIRMED, `refusal`: whether a person or the command line agrees to the list as it is now. */
  async function agreeAnew(refusal: unknown): Promise<boolean> {
    const list = await readList();
    refuseUnnamed(list);
    if (!isMore(consentTo(list))) throw refusal;
    return agree(list);
  }

  if (ports.breakLock && !(await breakLock(ports.breakLock))) return null;
  const mayBeOlder = !isAgain && !hasOtherFields;
  for (let isFirst = true; ; isFirst = false) {
    try {
      return await ports.recover(confirmed);
    } catch (error) {
      const failure = await ports.failureOf(error);
      if (isFirst && mayBeOlder && isUnknownKey(failure)) break;
      if (failure.coreError.code !== 'RECOVERY_NOT_CONFIRMED') throw error;
      if (!(await agreeAnew(error))) return null;
    }
  }
  if (named !== undefined) ports.refuseOlder();
  ports.tellOlder();
  return ports.recover(undefined);
}
