// `operation recover` brings nothing live that nobody agreed to. The first request agrees to nothing (`liveWrites: []`):
// where nothing may go live it does all the work, unasked. Else the server refuses it before anything is touched
// (RECOVERY_NOT_CONFIRMED); then the list is read and shown, and a yes sends exactly its IDs. When another change
// stopped meanwhile the server refuses again, and so it is asked again.
import type { Recovery, SiteStatus } from '../core-types.js';
import { isUnknownWord } from '../media/ask-versions.js';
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
  failureOf: (error: unknown) => Promise<CoreFailure>;
  /** The server does not know `liveWrites`: said before the request goes without it. */
  tellOlder: () => void;
  /** Removes the state lock of a process that is gone; null: not asked for. */
  breakLock: (() => Promise<void>) | null;
}

export interface RecoveryLimits {
  /** `liveWrites` of `--input`: never more than these. */
  named: readonly string[] | undefined;
  /** The input has fields of `--input` that an older server may refuse as well. */
  hasOtherFields: boolean;
}

const idsOf = (writes: readonly LiveWrite[]): string[] => writes.map((write) => write.operation_id);

/** Null: a person said no. */
export async function recoverAgreed(ports: RecoveryPorts, limits: RecoveryLimits): Promise<Recovery | null> {
  const { named, hasOtherFields } = limits;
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

  /** Whether the list was agreed to; the next request then sends it. */
  async function agree(list: LiveList): Promise<boolean> {
    if (!(await ports.agree(list, isAgain))) return false;
    isAgain = true;
    confirmed = 'writes' in list ? idsOf(list.writes) : named && [...named];
    return true;
  }

  /** Whether a yes to this list can help: it has something new, and nothing that `--input` leaves out. */
  function canAgreeTo(list: LiveList): boolean {
    if ('unread' in list) return true;
    const ids = idsOf(list.writes);
    const isAllowed = named === undefined || ids.every((id) => named.includes(id));
    return isAllowed && ids.some((id) => !confirmed?.includes(id));
  }

  /** The lock is removed only after the yes, so that a no changes nothing. */
  async function breakLock(remove: () => Promise<void>): Promise<boolean> {
    const list = await readList();
    if ('writes' in list && canAgreeTo(list) && !(await agree(list))) return false;
    await remove();
    return true;
  }

  if (ports.breakLock && !(await breakLock(ports.breakLock))) return null;
  for (;;) {
    try {
      return await ports.recover(confirmed);
    } catch (error) {
      const failure = await ports.failureOf(error);
      if (isUnknownWord(failure) && named === undefined && !hasOtherFields) {
        ports.tellOlder();
        return ports.recover(undefined);
      }
      if (failure.coreError.code !== 'RECOVERY_NOT_CONFIRMED') throw error;
      const list = await readList();
      if (!canAgreeTo(list)) throw error;
      if (!(await agree(list))) return null;
    }
  }
}
