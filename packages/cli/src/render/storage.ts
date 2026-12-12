// What `site storage` and `site move-storage` print before a move: where a site's releases are kept, a check
// of that storage or of storage it could move to, and the plan of a move. Key variables appear by name only:
// the answers never hold their values.
import type { MoveStoragePlan, StorageCheck, StorageSummary, StorageTargetCheck } from '../core-types.js';
import { COMMAND } from '../settings.js';

const C = COMMAND;

type Kind = StorageSummary['kind'];
type Place = MoveStoragePlan['from'];
type CheckStep = StorageCheck['steps'][number];
type Keys = NonNullable<StorageSummary['keys']>;

const KIND_NAMES: Record<Kind, string> = {
  local: "this server's disk",
  r2: 'Cloudflare R2',
  s3: 'Amazon S3',
  other: 'S3-compatible storage',
};

/** A kind of storage, in words. */
export function kindName(kind: Kind): string {
  return KIND_NAMES[kind];
}

/** A count for people: 12,345. */
export function count(value: number): string {
  return value.toLocaleString('en-US');
}

/** A size for people, in KiB, MiB or GiB. */
export function bytesText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

/** A place in one line: its kind, and its bucket or folder and address when the answer has them. */
export function placeText(place: Place): string {
  const where = [
    place.bucket === undefined ? null : `bucket ${place.bucket}`,
    place.folder === undefined ? null : `folder ${place.folder}`,
    place.endpoint === undefined ? null : place.endpoint,
  ].filter((part) => part !== null);
  return where.length === 0 ? kindName(place.kind) : `${kindName(place.kind)} (${where.join(', ')})`;
}

function keysText(names: { keyIdEnv?: string; secretEnv?: string }, keys: Keys): string {
  const keyId = `${names.keyIdEnv ?? 'key ID'}: ${keys.keyId}`;
  const secret = `${names.secretEnv ?? 'secret'}: ${keys.secret}`;
  return `${keyId} · ${secret}`;
}

function usageText(usage: StorageSummary['usage']): string {
  if (usage === null) return `not counted yet (\`${C} site storage --check\` counts it)`;
  const atLeast = usage.truncated ? 'at least ' : '';
  return `${atLeast}${count(usage.objects)} file(s), ${bytesText(usage.bytes)} (counted ${usage.countedAt})`;
}

function lastCheckText(check: StorageSummary['lastCheck']): string {
  if (check === null) return 'never';
  const read = check.read ? 'read ok' : 'read FAILED';
  const write = check.write ? 'write ok' : 'write FAILED';
  return `${check.at}: ${read}, ${write} (${check.by === 'move' ? 'by a move' : 'Check now'})`;
}

function whereLines(summary: StorageSummary): string[] {
  if (summary.details === 'hidden') return ["  Where      shown to the installation's owner only"];
  const rows: Array<[string, string | undefined]> = [
    ['Bucket', summary.bucket],
    ['Folder', summary.folder],
    ['Endpoint', summary.endpoint],
    ['Region', summary.region],
    ['Account', summary.accountId],
  ];
  const lines = rows.filter(([, value]) => value !== undefined).map(([name, value]) => `  ${name.padEnd(10)} ${value}`);
  if (summary.keys !== null) lines.push(`  Keys       ${keysText(summary, summary.keys)}`);
  return lines;
}

function previousLines(previous: StorageSummary['previous']): string[] {
  if (previous === null) return [];
  const where = placeText(previous);
  const state = previous.state === 'removing' ? 'being removed' : 'kept';
  const lines = [
    `  Old copy   ${where}: ${count(previous.objects)} file(s), ${bytesText(previous.bytes)} as of ` +
      `${previous.asOf}; ${state}`,
  ];
  if (previous.keys !== null) lines.push(`             keys ${keysText({}, previous.keys)}`);
  if (previous.state === 'kept')
    lines.push(
      `             remove it: \`${C} site remove-old-storage\`; move back to it: \`${C} site move-storage --back\``,
    );
  return lines;
}

function canMoveText(summary: StorageSummary): string {
  if (summary.canMove) return `can move now (\`${C} site move-storage --to …\`)`;
  const why = summary.moveUnavailable;
  return why ? `cannot move now: ${why.code}: ${why.message}` : 'cannot move now';
}

/** `site storage`: where the site's releases are kept, how much, the last check, the old copy. */
export function summaryLines(summary: StorageSummary): string[] {
  const free = summary.freeBytes === undefined ? [] : [`  Free       ${bytesText(summary.freeBytes)} on the disk`];
  return [
    `Storage of site ${summary.site}: ${kindName(summary.kind)}`,
    ...whereLines(summary),
    `  Usage      ${usageText(summary.usage)}`,
    ...free,
    `  Checked    ${lastCheckText(summary.lastCheck)}`,
    ...previousLines(summary.previous),
    `  Move       ${canMoveText(summary)}`,
  ];
}

function providerText(provider: CheckStep['provider']): string {
  if (provider === undefined) return '';
  return ` (HTTP ${provider.status}${provider.code === null ? '' : ` ${provider.code}`})`;
}

function variableText(variable: CheckStep['variable']): string {
  if (variable === undefined) return '';
  return variable === 'keyIdEnv' ? ' (the key ID variable is not set)' : ' (the secret variable is not set)';
}

function stepLine(step: CheckStep): string {
  const mark = step.ok === null ? 'not run' : step.ok ? 'ok' : 'FAILED';
  const code = step.code === undefined ? '' : ` ${step.code}`;
  const message = step.message === undefined ? '' : `: ${step.message}`;
  return `  ${mark.padEnd(8)}${step.id}${code}${message}${providerText(step.provider)}${variableText(step.variable)}`;
}

function leftoverLines(leftover: string[] | undefined): string[] {
  if (!leftover || leftover.length === 0) return [];
  return [`  Test files that could not be deleted: ${leftover.join(', ')}`];
}

/** `site storage --check`: each step of the check of the site's own storage, and the count it made. */
export function storageCheckLines(check: StorageCheck): string[] {
  const usage = check.usage === null ? [] : [`  Usage   ${usageText(check.usage)}`];
  return [
    `Check of the site's storage (${kindName(check.kind)}): ${check.ok ? 'passed' : 'FAILED'} at ${check.checkedAt}`,
    ...check.steps.map(stepLine),
    ...leftoverLines(check.leftover),
    ...usage,
  ];
}

function spaceLines(check: StorageTargetCheck): string[] {
  if (check.free === undefined || check.needed === undefined) return [];
  return [`  Space   ${bytesText(check.free)} free, the site has ${bytesText(check.needed)}`];
}

/** `site move-storage --check-only` and before a move: each step of the check of the new storage. */
export function targetCheckLines(check: StorageTargetCheck): string[] {
  const keys = check.checkedWith === null ? '' : ` with the key in ${check.checkedWith}`;
  const own = check.ownCopy ? ["  It holds this site's own earlier copy: a move goes on from it."] : [];
  return [
    `Check of the new storage (${kindName(check.kind)})${keys}: ${check.ok ? 'passed' : 'FAILED'}`,
    ...check.steps.map(stepLine),
    ...leftoverLines(check.leftover),
    ...spaceLines(check),
    ...own,
  ];
}

function includesText(includes: MoveStoragePlan['includes']): string {
  const parts = [
    includes.live ? 'live' : null,
    includes.preview ? 'preview' : null,
    `${count(includes.branchPreviews)} branch preview(s)`,
    `${count(includes.media)} media file(s)`,
    `${count(includes.codeReleases)} code release(s)`,
    `${count(includes.releases)} site release(s)`,
  ];
  return parts.filter((part) => part !== null).join(', ');
}

function filesLine(plan: MoveStoragePlan): string {
  const atLeast = plan.truncated ? 'at least ' : '';
  return (
    `  Files      ${atLeast}${count(plan.objects)} (${bytesText(plan.bytes)}), the largest ` +
    `${bytesText(plan.largestObjectBytes)}`
  );
}

function resumeLines(resume: MoveStoragePlan['resume']): string[] {
  if (resume === null) return [];
  const failed = resume.failedAt === null ? '' : `, failed at ${resume.failedAt}`;
  return [
    `  Unfinished move ${resume.move}: ${count(resume.copied)} of ${count(resume.total)} file(s) copied${failed}. ` +
      `Resume it: \`${C} site move-storage --resume\`.`,
  ];
}

function publishingLine(pausePublishing: boolean): string {
  if (pausePublishing)
    return '  Publishing PAUSED for the whole move (--pause-publishing); open again when it ends or stops.';
  return '  Publishing goes on during the copy; it waits a moment at the switch (--pause-publishing waits throughout).';
}

/** `site move-storage --dry-run` and before a move: what moves, from where to where, and what stops it now. */
export function planLines(plan: MoveStoragePlan, pausePublishing: boolean): string[] {
  const lines = [
    `Move the storage of site ${plan.site}`,
    `  From       ${placeText(plan.from)}`,
    `  To         ${placeText(plan.to)}`,
    filesLine(plan),
    `  Includes   ${includesText(plan.includes)}`,
  ];
  if (plan.ontoPrevious) lines.push('  Move back: only what the old copy lacks is copied; everything is checked.');
  if (plan.unfinishedOperations > 0)
    lines.push(
      `  ${count(plan.unfinishedOperations)} operation(s) of this site are unfinished: the copy goes on, the switch ` +
        'waits for them.',
    );
  lines.push(...resumeLines(plan.resume));
  lines.push(...plan.warnings.map((warning) => `  Warning ${warning.code}: ${warning.message}`));
  lines.push(publishingLine(pausePublishing));
  lines.push('  The old storage is kept as it is: move back to it or remove it after the move.');
  if (plan.problem) lines.push(`Refused now: ${plan.problem.code}: ${plan.problem.message}`);
  return lines;
}
