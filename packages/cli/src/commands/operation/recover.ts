import { Flags } from '@oclif/core';

import { CoreCommand } from '../../core-command.js';
import { NEEDS_ENGINE } from '../../core-flags.js';
import { type LocalCore, localRuntime } from '../../local-runtime.js';
import type { CoreInput, Recovery, SiteStatus } from '../../core-types.js';
import { failureOf } from '../../command-error.js';
import { harmlessAnswer, oneLine } from '../../lib/plain-text.js';
import { shellWord } from '../../lib/shell-word.js';
import { targetFlagsOf } from '../../media/restore-command.js';
import { type LiveList, type RecoveryPorts, recoverAgreed } from '../../recovery/recover-agreed.js';
import { type LiveWrite, liveWriteLines, liveWriteText, unreadWriteLines } from '../../render/live-writes.js';
import { recoveryLines } from '../../render/recovery.js';
import { COMMAND } from '../../settings.js';
import { yesFlag } from '../../terminal.js';

/**
 * Exit status of `operation recover --wait` when cache refreshes are still pending at its deadline (they stay
 * recorded).
 */
export const EXIT_REFRESH_PENDING = 3;

/** The lock is the engine's, and removing it is the operator's call on the host that runs it. */
const BREAK_LOCK_HERE = localRuntime()
  ? "needs the site's local configuration; it does not apply with a server."
  : NEEDS_ENGINE;

const OLDER_SERVER =
  'This server is older than this command and cannot tell what may go live, so nobody is asked: whatever stopped on ' +
  'its way to live may go live now.';

type RecoverInput = CoreInput<'operations.recover'>;

/** The flags that say what is asked, and those of the command that is printed. */
interface RecoverFlags {
  yes: boolean;
  wait: boolean;
  'wait-timeout'?: number | undefined;
  'break-lock': boolean;
  config?: string | undefined;
  input?: string | undefined;
}

interface Asking {
  isAgain: boolean;
  flags: RecoverFlags;
  command: string;
}

export default class OperationRecover extends CoreCommand {
  static description =
    'Find out what happened to interrupted operations, finish the engine’s interrupted work and pending cache ' +
    'refreshes; never runs an operation again. A publication, rollback, unpublish or code release that stopped on its ' +
    'way may go live now: it is named and asked about first (core operations.recover)';

  static examples = [
    '<%= config.bin %> operation recover --wait',
    '<%= config.bin %> operation recover --wait --yes   # scripts: also what may go live',
    '<%= config.bin %> operation recover --break-lock --wait   # only when the process named by STATE_LOCKED is gone',
  ];

  static flags = {
    ...CoreCommand.siteFlags,
    wait: Flags.boolean({
      description:
        'also wait (bounded) for pending cache refreshes; those still pending then stay recorded and the exit ' +
        'status is 3',
    }),
    'wait-timeout': Flags.integer({ min: 0, description: 'limit of --wait in seconds (default: settle delay + 90 s)' }),
    'break-lock': Flags.boolean({
      description: localRuntime()
        ? 'first remove a state lock left by a process that is gone (for example on another host name)'
        : 'remove a state lock left by a process that is gone (on the server: needs the engine there)',
    }),
    ...CoreCommand.timingsFlag,
    ...CoreCommand.inputFlag,
    ...yesFlag(
      'do not ask about what may go live; required for that without a terminal and with --json (needless when only ' +
        'cache refreshes wait)',
    ),
  };

  /** What nobody agreed to, and the command that does: for the answer of `--json`. */
  private notAgreed: { mayGoLive: object[] | null; command: string } | null = null;
  private isLockRemoved = false;

  async run(): Promise<unknown> {
    const { flags } = await this.parse(OperationRecover);
    if (flags['break-lock'] && !this.local) this.error(`--break-lock ${BREAK_LOCK_HERE}`, { exit: 2 });
    const input = await this.resolveInput(flags.input, async () => {
      const { site } = await this.siteInput(flags.site);
      if (!flags.wait) return { site, waitMs: null };
      return {
        site,
        waitMs:
          flags['wait-timeout'] === undefined
            ? (await this.settleDelayMs(site)) + 90_000
            : flags['wait-timeout'] * 1000,
      };
    });
    // One time for all requests, a person's answer included.
    const answer = await this.timed('recover', flags.timings, () => this.recoverAgreed(input, flags));
    if (answer === null) return null;
    if (!this.jsonEnabled()) for (const line of recoveryLines(answer)) this.log(line);
    if (input.waitMs !== null && answer.engine.cacheRefresh.state === 'pending')
      process.exitCode = EXIT_REFRESH_PENDING;
    return answer;
  }

  private recoverAgreed(input: RecoverInput, flags: RecoverFlags): Promise<Recovery | null> {
    const { site, waitMs, liveWrites: named, ...others } = input;
    const { local } = this;
    const ports: RecoveryPorts = {
      recover: (liveWrites) => {
        const limit = liveWrites === undefined ? {} : { liveWrites };
        return this.core.operations.recover({ ...others, site, waitMs, ...limit });
      },
      status: () => this.core.sites.status({ site }),
      agree: (list, isAgain) => this.agreeTo(list, { isAgain, flags, command: this.commandWithYes(site, flags) }),
      failureOf,
      tellOlder: () => this.say(OLDER_SERVER),
      breakLock: flags['break-lock'] && local ? () => this.breakLock(local, site) : null,
    };
    return recoverAgreed(ports, { named, hasOtherFields: Object.keys(others).length > 0 });
  }

  private async breakLock(local: LocalCore, site: string): Promise<void> {
    this.log(await local.breakLock(site));
    this.isLockRemoved = true;
  }

  /** `--yes` agrees to the first list; one that changed since is asked about, or refused where nobody can be asked. */
  private async agreeTo(list: LiveList, { isAgain, flags, command }: Asking): Promise<boolean> {
    const isGiven = flags.yes && !isAgain;
    const lines =
      'unread' in list
        ? unreadWriteLines(list.unread)
        : liveWriteLines(
            list.writes.map((write) => liveWriteText(write, list.status)),
            isAgain,
          );
    for (const line of lines) this.say(line);
    if (!isGiven && !this.canAsk) this.refuseList(list, { isAgain, command });
    return this.agreed(isGiven, 'Finish it? It may go live.', this.unchanged);
  }

  /** What is true when it ends without a yes. */
  private get unchanged(): string {
    return this.isLockRemoved ? 'Only the lock was removed.' : 'Nothing was changed.';
  }

  /** The command stands on a line of its own: the lines of an error are broken at the width of the terminal. */
  private refuseList(list: LiveList, { isAgain, command }: Pick<Asking, 'isAgain' | 'command'>): never {
    this.notAgreed = {
      mayGoLive: 'unread' in list ? null : harmlessAnswer(list.writes.map(writeJson(list.status))),
      command,
    };
    this.say(`To finish it:\n  ${command}`);
    const why = isAgain
      ? 'What may go live is no longer what --yes agreed to. Look at the list and run the command again.'
      : 'It may go live, and nobody can be asked here (no terminal, or --json): add --yes.';
    this.refuseUnasked(`${why} ${this.unchanged}`);
  }

  /** This command line with `--yes`, for the same site wherever it is run. A lock is not removed twice. */
  private commandWithYes(site: string, flags: RecoverFlags): string {
    const target = this.local ? `--site ${shellWord(site)}` : targetFlagsOf({ origin: this.target.origin, site });
    const words = [
      `${COMMAND} operation recover`,
      flags.input === undefined ? target : this.inputWords(flags.input),
      ...(flags.config === undefined ? [] : [`--config ${shellWord(flags.config)}`]),
      ...(flags['break-lock'] && !this.isLockRemoved ? ['--break-lock'] : []),
      ...(flags.wait ? ['--wait'] : []),
      ...(flags['wait-timeout'] === undefined ? [] : [`--wait-timeout ${flags['wait-timeout']}`]),
      ...(this.jsonEnabled() ? ['--json'] : []),
      '--yes',
    ];
    return oneLine(words.join(' '));
  }

  /** `--input` names the site itself. */
  private inputWords(input: string): string {
    const words = `--input ${shellWord(input)}`;
    return this.local ? words : `${words} --server ${shellWord(this.target.origin)}`;
  }

  protected toErrorJson(error: unknown): unknown {
    return { ...(super.toErrorJson(error) as object), ...this.notAgreed };
  }
}

/** A change that may go live, in the answer of `--json`. */
const writeJson = (status: SiteStatus) => (write: LiveWrite) => ({
  id: write.operation_id,
  kind: write.kind,
  pages: write.pages,
  startedAt: write.created_at,
  redirects: write.redirects === true,
  text: liveWriteText(write, status),
});
