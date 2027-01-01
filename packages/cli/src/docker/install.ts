// `foliwake docker install [name]`: the answers (install-plan.ts) → the files in
// ~/.config/foliwake/docker/<name>/ → pull → `up -d --wait` → the address, the owner's one-time
// sign-in link and the next commands. Until the containers exist a failure removes the files again,
// so a second try starts clean.
import { askerOf } from './asker.js';
import { composeFile } from './compose-file.js';
import { type DockerContext, DockerUsageError } from './context.js';
import { type InstallPlan, type InstallRequest, planEnv, planSummary } from './install-plan.js';
import { agreedPlan } from './install-questions.js';
import { writeVerified } from './env-verify.js';
import { type PullPolicy, downloadMissing, extraImages, pullImage } from './images.js';
import { dataVolume, findInstance } from './instance.js';
import { withInstanceLock } from './instance-lock.js';
import { composeArgs, composeEnv, hasSettings, undoUnlessDone } from './settings-files.js';
import { startInstance } from './start.js';
import { step } from './step.js';
import { hasProjectFile } from '../project-folder.js';
import { readConnection } from '../remote/connection.js';
import { nameOrigin } from '../remote/servers.js';
import { COMMAND } from '../settings.js';

const READY = 'Foliwake is ready at ';
const LINK = /one-time sign-in link \([^)]*\): (\S+)/;

export interface InstallOptions {
  /** Open the sign-in link in the browser: true/false, or undefined = ask in a terminal. */
  open?: boolean;
  /** The defaults are agreed to (--yes): in a terminal too, only what has none is asked. */
  isAgreed?: boolean;
  /** The folder of the command, for the next step. */
  cwd?: string;
  /** When to pull the image (default always). */
  pull?: PullPolicy;
  /** How long to wait for the ready line in the log (ms). */
  readyTimeoutMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The ready block of the log once it is printed (or null after the timeout). */
async function readyLog(
  ctx: DockerContext,
  name: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const logs = await ctx.docker.run(['compose', '-p', name, 'logs', '--no-log-prefix', 'foliwake'], {
      env: composeEnv(ctx.env),
      signal,
    });
    const at = logs.stdout.lastIndexOf(READY);
    if (at !== -1) return logs.stdout.slice(at);
    if (Date.now() > deadline) return null;
    await sleep(500);
  }
}

/** Whether the name is as free as when the questions were asked: another command may have worked on it meanwhile. */
async function checkStillFree(ctx: DockerContext, { name, reuseData }: InstallPlan): Promise<void> {
  const { containers, volumes } = await findInstance(ctx, name);
  const hasData = volumes.some((volume) => volume.name === dataVolume(name));
  // Data with settings is an instance that was restored while the questions were asked.
  const isRestored = hasData && hasSettings(ctx.env, name);
  if (containers.length === 0 && hasData === reuseData && !isRestored) return;
  throw new DockerUsageError(`${name} was changed by another command meanwhile. Nothing was installed; run it again.`);
}

/** Runs `install`; resolves to the exit status. Throws DockerUsageError (2) or DockerFailure (1). */
export async function runInstall(
  ctx: DockerContext,
  request: InstallRequest,
  options: InstallOptions = {},
): Promise<number> {
  if (ctx.interactive) askerOf(ctx).intro('Install Foliwake in Docker');
  const plan = await agreedPlan(ctx, request, { isAgreed: options.isAgreed });
  const hasSeenPlan = ctx.interactive && !options.isAgreed;
  ctx.err(`Installing ${hasSeenPlan ? `${plan.name} · ${plan.image}` : planSummary(plan)}`);
  const cache = plan.cache?.cache ?? 'none';
  const compose = await composeFile({ name: plan.name, traces: plan.traces, cliVersion: ctx.cliVersion, cache });
  await withInstanceLock(ctx, plan.name, 'install', async () => {
    await checkStillFree(ctx, plan);
    // Only a folder this install created is removed; files that were there come back as they were.
    await undoUnlessDone(ctx, plan.name, async () => {
      const files = { compose, env: { values: planEnv(plan) } };
      const { dir, platform } = await writeVerified(ctx, plan.name, files);
      ctx.err(`Its settings are in ${dir}.`);
      await pullImage(ctx, plan.image, platform, options.pull);
      await downloadMissing(ctx, extraImages(compose), platform);
    });
    const remove = `\`${COMMAND} docker remove ${plan.name}\` takes it away again.`;
    await startInstance(ctx, plan.name, { hint: remove });
  });
  const reading = { doing: `Reading the sign-in link from the log of ${plan.name}` };
  const timeoutMs = options.readyTimeoutMs ?? 30_000;
  const log = await step(ctx, reading, (signal) => readyLog(ctx, plan.name, timeoutMs, signal));
  const link = log ? LINK.exec(log)?.[1] : undefined;
  ctx.out(`Foliwake is ready at ${plan.publicOrigin}/`);
  if (link) {
    ctx.out(`Owner ${plan.ownerEmail ?? ''}: one-time sign-in link (15 minutes): ${link}`);
    ctx.err(
      'Keep this link and the log private: until the owner has signed in once, ' +
        'anyone with it can sign in as the owner.',
    );
    const open =
      options.open ?? (ctx.interactive ? await askerOf(ctx).confirm('Open it in your browser now?', true) : false);
    if (open) (ctx.openBrowser ?? defaultOpenBrowser)(link);
  } else {
    const account = plan.ownerEmail ? '' : ' --email <address>';
    ctx.out(`A sign-in link for an account: ${COMMAND} docker link ${plan.name}${account}`);
  }
  if (plan.jaeger) ctx.out(`Traces: Jaeger at http://127.0.0.1:${plan.jaeger.port}/ (service foliwake)`);
  ctx.out(`Next: ${nextCommand(options.cwd ?? process.cwd(), plan.publicOrigin)}`);
  ctx.out(`Later: ${COMMAND} docker status ${plan.name} · logs · link · update · remove`);
  return 0;
}

/** What to do with the new server: send the project of this folder there, connect it first, or make one. */
function nextCommand(cwd: string, origin: string): string {
  const link = readConnection(cwd);
  if (link && nameOrigin(link.server) === origin) return `${COMMAND} preview`;
  return hasProjectFile(cwd) && link === null ? `${COMMAND} connect` : `${COMMAND} create my-site`;
}

function defaultOpenBrowser(url: string): void {
  void import('../settings.js').then(({ openBrowser }) => openBrowser(url));
}
