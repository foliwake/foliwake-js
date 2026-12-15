// `foliwake page check` of the project in this folder, without the engine on this computer: the engine's own
// `page check` in a throwaway container of the image `dev` runs in (container.ts), with this folder mounted and no
// network. Before it starts, project-sites.ts confirms that the container will see every folder of the site.
import { type DockerContext, DockerFailure } from '../docker/context.js';
import { checkDaemon } from '../docker/engine.js';
import { type DockerResult, failureText } from '../docker/runner.js';
import { PROJECT_FILE } from '../project-folder.js';
import { devImage, engineContainer, hostUser, mountPoint, refuseUnmountable } from './container.js';
import { effectiveSite, refuseUnseenFolders } from './project-sites.js';

/** From this exit code on, Docker did not run the check to its end (125 to 127), or something stopped it (a signal). */
const NOT_THE_CHECK = 125;

export interface ProjectCheckRequest {
  /** The command's own flags as given. */
  args: readonly string[];
  site: string | undefined;
  input: string | undefined;
  json: boolean;
}

export interface ProjectCheck {
  exit: number;
  /** With `json`: the engine's answer, the result of the check or `{ "error": … }`. */
  answer?: object;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const notRun = (code: number, text: string): DockerFailure =>
  new DockerFailure(`The check did not run: Docker ended with exit code ${code}.${text ? `\n${text}` : ''}`);

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** Whether the engine's answer is a finished check that its exit code agrees with: 0 without errors, 1 with. */
function isValidation(answer: Json, exit: number): boolean {
  const { pages, errors, warnings, provisional, diagnostics } = answer;
  const complete = isCount(pages) && isCount(errors) && isCount(warnings) && typeof provisional === 'boolean';
  return complete && Array.isArray(diagnostics) && exit === (errors > 0 ? 1 : 0);
}

/** Whether it is a refusal of the engine, `{ "error": { "message": … } }`, with an exit code that says so. */
function isRefusal(answer: Json, exit: number): boolean {
  const { error } = answer;
  return exit !== 0 && isObject(error) && typeof error.message === 'string' && error.message !== '';
}

/** The one JSON object the engine printed; its stderr goes to ours. Anything else is no finished check. */
function answerOf(result: DockerResult, ctx: DockerContext): ProjectCheck {
  if (result.stderr.trim()) ctx.err(result.stderr.trimEnd());
  if (result.code >= NOT_THE_CHECK) throw notRun(result.code, failureText(result));
  let answer: unknown = null;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    // not the engine's answer: below
  }
  if (isObject(answer) && (isValidation(answer, result.code) || isRefusal(answer, result.code)))
    return { exit: result.code, answer };
  throw new DockerFailure(
    `The engine in Docker gave no usable answer (exit code ${result.code}), so nothing counts as checked. ` +
      'Run it again without --json to see what it prints.',
  );
}

/** Checks the project in `cwd`: prints the engine's output, or with `json` returns its answer. */
export async function checkProjectInDocker(
  ctx: DockerContext,
  request: ProjectCheckRequest,
  cwd: string = process.cwd(),
): Promise<ProjectCheck> {
  const mount = mountPoint(cwd);
  refuseUnmountable(cwd, 'page check');
  await refuseUnseenFolders(cwd, effectiveSite(request));
  await checkDaemon(ctx);
  const { image, from } = await devImage(ctx, undefined, cwd);
  ctx.err(`Checking this project (${PROJECT_FILE}) with the Foliwake engine in Docker: ${image} (${from}).`);
  const container = engineContainer({ cwd, mount, user: hostUser() });
  const run = ['run', '--rm', '--network', 'none', ...container, image, 'page', 'check', ...request.args];
  if (request.json) return answerOf(await ctx.docker.run(run), ctx);
  const exit = await ctx.docker.attached(run);
  if (exit >= NOT_THE_CHECK) throw notRun(exit, '');
  return { exit };
}
