import path from 'node:path';

import { Errors, Flags } from '@oclif/core';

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

interface Asked {
  flags: RecoverFlags;
  input: RecoverInput;
}

type Asking = Asked & { isAgain: boolean };
type Refusal = Asked & { why: string };

const OLDER_CANNOT_LIMIT =
  'This server is older than this command and cannot keep to the changes that you named, so it recovered nothing. ' +
  'Update the server first. Without the names whatever stopped on its way may go live, and nobody is asked.';

const NOBODY = 'It may go live, and nobody can be asked here (no terminal, or --json): add --yes.';
const CHANGED = 'What may go live is no longer what --yes agreed to: look at the list again.';
const UNNAMED = 'Something may go live that the command line does not name (--allow-live, or liveWrites of --input).';

/** The ID of an operation of the engine, as `sites.status` lists it. */
const LIVE_WRITE_ID = /^op_[0-9a-f]{32}$/;

async function liveWriteId(id: string): Promise<string> {
  if (LIVE_WRITE_ID.test(id)) return id;
  process.exitCode = 2; // with --json oclif exits 1 otherwise, whatever the error says
  throw new Errors.CLIError(`--allow-live takes IDs such as op_…, separated by commas. Nothing was changed.`, {
    exit: 2,
  });
}

/** The file named by `--config` or FOLIWAKE_CONFIG, absolute; null: the engine found one in this folder. */
function namedConfigFile(flag: string | undefined): string | null {
  const named = flag || process.env.FOLIWAKE_CONFIG;
  return named ? path.resolve(named) : null;
}

/**
 * Before the printed command, when the engine found the configuration in this folder: it is found there again, wherever
 * the command is run. It is not named with `--config`, because the engine trusts a named file without a check.
 */
const inThisFolder = (): string => `cd ${shellWord(process.cwd())} && FOLIWAKE_SERVER= FOLIWAKE_CONFIG= `;

export default class OperationRecover extends CoreCommand {
  static description =
    'Check interrupted operations and try to settle them, with the engine’s interrupted work and pending cache ' +
    'refreshes; never runs an operation again. A publication, rollback, unpublish or code release that stopped ' +
    'on its way may go live now: it is named and asked about first (core operations.recover)';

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
    'allow-live': Flags.string({
      multiple: true,
      delimiter: ',',
      exclusive: ['input'],
      helpValue: 'op_…,op_…',
      parse: liveWriteId,
      description:
        'the interrupted changes that may go live, as the command listed them; refused when another one may too. ' +
        'It is no yes: see --yes. With --input, name them in its liveWrites',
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
  /** The step of `--break-lock` was done, whether or not there was a lock. */
  private isPastLock = false;

  async run(): Promise<unknown> {
    const { flags } = await this.parse(OperationRecover);
    if (flags['break-lock'] && !this.local) this.error(`--break-lock ${BREAK_LOCK_HERE}`, { exit: 2 });
    const input = await this.resolveInput(flags.input, async () => {
      const allowed = flags['allow-live'];
      const named = {
        ...(await this.siteInput(flags.site)),
        ...(allowed === undefined ? {} : { liveWrites: allowed }),
      };
      const { site } = named;
      if (!flags.wait) return { ...named, waitMs: null };
      return {
        ...named,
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
      agree: (list, isAgain) => this.agreeTo(list, { isAgain, flags, input }),
      refuseUnnamed: (list) => {
        this.sayList(list, false);
        return this.refuseList(list, { why: UNNAMED, flags, input });
      },
      failureOf,
      refuseOlder: () => this.refuseUnasked(`${OLDER_CANNOT_LIMIT} ${this.unchanged}`),
      tellOlder: () => this.say(OLDER_SERVER),
      breakLock: flags['break-lock'] && local ? () => this.breakLock(local, site) : null,
    };
    return recoverAgreed(ports, { named, hasOtherFields: Object.keys(others).length > 0 });
  }

  /** The engine's line says whether there was a lock; with `--json` it goes to stderr. */
  private async breakLock(local: LocalCore, site: string): Promise<void> {
    const line = await local.breakLock(site);
    if (this.jsonEnabled()) this.say(line);
    else this.log(line);
    this.isPastLock = true;
  }

  private sayList(list: LiveList, isAgain: boolean): void {
    const isUnread = 'unread' in list;
    const lines = isUnread ? unreadWriteLines(list.unread) : liveWriteLines(list.writes, list.status, isAgain);
    for (const line of lines) this.say(line);
  }

  /** `--yes` agrees to the first list; one that changed since is asked about, or refused where nobody can be asked. */
  private async agreeTo(list: LiveList, { isAgain, flags, input }: Asking): Promise<boolean> {
    const isGiven = flags.yes && !isAgain;
    this.sayList(list, isAgain);
    if (!isGiven && !this.canAsk) this.refuseList(list, { why: isAgain ? CHANGED : NOBODY, flags, input });
    return this.agreed(isGiven, 'Try to finish it? It may go live.', this.unchanged);
  }

  /** What is true when it ends without a yes. */
  private get unchanged(): string {
    return this.isPastLock ? 'No operation was changed.' : 'Nothing was changed.';
  }

  /** The command stands on a line of its own: the lines of an error are broken at the width of the terminal. */
  private refuseList(list: LiveList, { why, flags, input }: Refusal): never {
    const isUnread = 'unread' in list;
    const command = this.commandWithYes(isUnread ? null : list.writes, flags, input);
    const mayGoLive = isUnread ? null : harmlessAnswer(list.writes.map(writeJson(list.status)));
    this.notAgreed = { mayGoLive, command };
    this.say(`To agree to it:\n  ${command}`);
    this.refuseUnasked(`${why} ${this.unchanged}`);
  }

  /**
   * This command line with `--yes`, for the same site wherever it is run and for these changes alone: one that stops
   * before it is run is not agreed to. `writes` null: they could not be read. The lock is not removed twice.
   */
  private commandWithYes(writes: LiveWrite[] | null, flags: RecoverFlags, input: RecoverInput): string {
    const liveWrites = writes?.map((write) => write.operation_id) ?? input.liveWrites;
    const config = this.local ? namedConfigFile(flags.config) : null;
    const start = this.local && config === null ? inThisFolder() : '';
    const words = [
      `${start}${COMMAND} operation recover`,
      ...(flags.input === undefined ? this.flagWords(input.site, liveWrites) : this.inputWords(input, liveWrites)),
      ...(config === null ? [] : [`--config ${shellWord(config)}`]),
      ...(flags['break-lock'] && !this.isPastLock ? ['--break-lock'] : []),
      ...(flags.wait ? ['--wait'] : []),
      ...(flags['wait-timeout'] === undefined ? [] : [`--wait-timeout ${flags['wait-timeout']}`]),
      ...(this.jsonEnabled() ? ['--json'] : []),
      '--yes',
    ];
    return oneLine(words.join(' '));
  }

  private flagWords(site: string, liveWrites: string[] | undefined): string[] {
    const target = this.local ? `--site ${shellWord(site)}` : targetFlagsOf({ origin: this.target.origin, site });
    return liveWrites === undefined ? [target] : [target, `--allow-live ${shellWord(liveWrites.join(','))}`];
  }

  /** `--input` names the site itself, and the changes in its `liveWrites`. */
  private inputWords(input: RecoverInput, liveWrites: string[] | undefined): string[] {
    const json = JSON.stringify(liveWrites === undefined ? input : { ...input, liveWrites });
    const words = [`--input ${shellWord(json)}`];
    return this.local ? words : [...words, `--server ${shellWord(this.target.origin)}`];
  }

  protected toErrorJson(error: unknown): unknown {
    return { ...(super.toErrorJson(error) as object), ...this.notAgreed };
  }
}

/** A change that may go live, in the answer of `--json`. `redirects` null: the server does not say. */
const writeJson = (status: SiteStatus) => (write: LiveWrite) => ({
  id: write.operation_id,
  kind: write.kind,
  pages: write.pages,
  startedAt: write.created_at,
  redirects: write.redirects ?? null,
  text: liveWriteText(write, status),
});
