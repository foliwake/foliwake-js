// `foliwake site move-storage --site <id> --to local|r2|s3|other …`: check the new storage, show the plan, move
// the site's storage there and follow the move; also move back (--back), resume (--resume) and stop (--stop).
// Core sites.checkStorageTarget, moveStoragePlan, moveStorage, storageMove, resumeStorageMove, stopStorageMove.
import { Flags } from '@oclif/core';

import type { MoveStoragePlan, MoveView, Operation, StorageTarget } from '../../core-types.js';
import { planLines, targetCheckLines } from '../../render/storage.js';
import { moveEndLines, moveLines } from '../../render/storage-move.js';
import { COMMAND } from '../../settings.js';
import { StorageCommand } from '../../storage-command.js';
import { namesTarget, type TargetFlags, targetFlags, targetFromFlags } from '../../storage-target-flags.js';

const MODES = ['to', 'back', 'resume', 'stop'];
const others = (mode: string) => MODES.filter((name) => name !== mode);

type StartFlags = {
  'check-only': boolean;
  'dry-run': boolean;
  'pause-publishing': boolean;
  confirm?: string | undefined;
  yes: boolean;
  wait: boolean;
};

export default class SiteMoveStorage extends StorageCommand {
  static description =
    "Move a site's storage to other storage: checks it, prints the plan, asks for the site id, then copies " +
    'every file, checks each one, switches the site over and refreshes its caches, with progress. Publishing ' +
    'goes on during the copy unless --pause-publishing. The old storage is kept: --back moves back to it. ' +
    "Key variables are named, never given (the installation's owner only; core sites.moveStorage)";

  static examples = [
    '<%= config.bin %> site move-storage --site my-site --to r2 --account-id 0123…cdef --bucket my-site-r2 ' +
      '--access-key-env MY_SITE_R2_KEY_ID --secret-key-env MY_SITE_R2_SECRET --dry-run',
    '<%= config.bin %> site move-storage --site my-site --to local --pause-publishing',
    '<%= config.bin %> site move-storage --site my-site --to s3 --region eu-central-1 --bucket my-site-s3 ' +
      '--access-key-env S3_KEY_ID --secret-key-env S3_SECRET --confirm my-site --json',
    '<%= config.bin %> site move-storage --site my-site --stop',
    '<%= config.bin %> site move-storage --site my-site --resume',
    '<%= config.bin %> site move-storage --site my-site --back',
  ];

  static flags = {
    ...StorageCommand.siteFlags,
    ...targetFlags,
    back: Flags.boolean({ description: 'move back to the old copy the last move kept', exclusive: others('back') }),
    resume: Flags.boolean({
      description: 'run a stopped or failed move again from where it was',
      exclusive: others('resume'),
    }),
    stop: Flags.boolean({
      description: 'stop the running move between files, before its switch',
      exclusive: others('stop'),
    }),
    'check-only': Flags.boolean({
      description: 'only check the new storage (it writes and deletes test files under _probe/ only)',
    }),
    'dry-run': Flags.boolean({
      description: 'check the new storage and print the plan; move nothing',
    }),
    'pause-publishing': Flags.boolean({
      description:
        'publishing, previews, rollbacks, code releases and branch previews of the site wait for the whole move',
    }),
    confirm: Flags.string({
      description: 'the site id, typed again: confirms the move without a question (needed without a terminal)',
      exclusive: ['yes'],
    }),
    yes: Flags.boolean({ description: 'confirm the move without a question', exclusive: ['confirm'] }),
    wait: Flags.boolean({
      allowNo: true,
      default: true,
      description: 'follow the move until it ends (--json: the last sites.storageMove); --no-wait: print its operation',
    }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(SiteMoveStorage);
    const { site } = await this.siteInput(flags.site);
    if (flags.stop) return this.stop(site, flags);
    if (flags.resume) return this.resume(site, flags);
    return this.start(site, this.targetOf(flags), flags);
  }

  /** `--back`: the kept old copy; else the storage `--to` and its flags name. Wrong flags exit 2. */
  private targetOf(flags: TargetFlags & { back: boolean }): StorageTarget {
    if (flags.back) return { kind: 'previous' };
    if (flags.to === undefined)
      this.error('Name the new storage with --to, or use --back, --resume or --stop.', { exit: 2 });
    const named = targetFromFlags(flags);
    if ('problem' in named) this.error(named.problem, { exit: 2 });
    return named.target;
  }

  private async start(site: string, target: StorageTarget, flags: StartFlags) {
    const check = await this.core.sites.checkStorageTarget({ site, target });
    for (const line of targetCheckLines(check)) this.log(line);
    if (flags['check-only'] || !check.ok) return this.ended(check, check.ok);
    const plan = await this.core.sites.moveStoragePlan({ site, target });
    for (const line of planLines(plan, flags['pause-publishing'])) this.log(line);
    if (flags['dry-run'] || plan.problem !== null) return this.ended(plan, plan.problem === null);
    const confirm = await this.confirmation(plan, flags);
    const pause = flags['pause-publishing'] ? { pausePublishing: true } : {};
    const accepted = await this.core.sites.moveStorage({ site, target, confirm, expect: plan.expect, ...pause });
    return this.afterAccepted(site, accepted, flags.wait);
  }

  private async resume(site: string, flags: TargetFlags & StartFlags) {
    this.refuseStartFlags(flags, '--resume');
    const move = await this.requireMove(site);
    const accepted = await this.core.sites.resumeStorageMove({ site, move: move.id });
    return this.afterAccepted(site, accepted, flags.wait);
  }

  private async stop(site: string, flags: TargetFlags & StartFlags): Promise<MoveView> {
    this.refuseStartFlags(flags, '--stop');
    const move = await this.requireMove(site);
    const view = await this.core.sites.stopStorageMove({ site, move: move.id });
    this.log('Stopping: the move stops after the files in flight, before its switch. The site keeps its storage.');
    for (const line of moveLines(view)) this.log(line);
    return view;
  }

  /** --resume and --stop act on the site's move: flags of a new move do not go with them. */
  private refuseStartFlags(flags: TargetFlags & StartFlags, mode: string): void {
    const startOnly = flags['check-only'] || flags['dry-run'] || flags['pause-publishing'];
    if (!namesTarget(flags) && !startOnly) return;
    const text = `${mode} acts on the site's move: it takes no storage flags, --check-only, --dry-run`;
    this.error(`${text} or --pause-publishing.`, { exit: 2 });
  }

  /** The site id: --confirm, the plan's with --yes, else typed in a terminal. */
  private async confirmation(plan: MoveStoragePlan, flags: StartFlags): Promise<string> {
    if (flags.confirm !== undefined) return flags.confirm;
    if (flags.yes) return plan.confirm;
    return this.askSiteId(plan.confirm, 'to move its storage', '--confirm <site-id> or --yes');
  }

  /** A move accepted or resumed: followed to its end, or with --no-wait its operation. */
  private async afterAccepted(site: string, accepted: Operation, wait: boolean) {
    if (!wait) {
      this.log(`Move started (operation ${accepted.id}). Follow it: \`${COMMAND} site storage --wait\`.`);
      return accepted;
    }
    const answer = await this.followMoveOf(site);
    if (answer.move === null) return this.ended(answer, false);
    const result = await this.moveResult(site, answer.move);
    for (const line of moveEndLines(site, answer.move, result)) this.log(line);
    return this.ended(answer, answer.move.state === 'done');
  }

  private ended<T>(answer: T, ok: boolean): T {
    process.exitCode = ok ? 0 : 1;
    return answer;
  }
}
