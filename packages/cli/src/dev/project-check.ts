// `foliwake page check` of the project in this folder, without the engine on this computer: the engine's own
// `page check` in a throwaway container of the image `dev` runs in (container.ts), with this folder mounted and no
// network. Before it starts, project-sites.ts confirms that the container will see every folder of the site.
import { type DockerContext, DockerFailure } from '../docker/context.js';
import { checkDaemon } from '../docker/engine.js';
import { downloadMissing } from '../docker/images.js';
import { type DockerResult, failureText } from '../docker/runner.js';
import { PROJECT_FILE } from '../project-folder.js';
import { devImage, engineContainer, hostUser, mountPoint, refuseUnmountable } from './container.js';
import { engineAnswer } from './engine-answer.js';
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

const notRun = (code: number, text: string): DockerFailure =>
  new DockerFailure(`The check did not run: Docker ended with exit code ${code}.${text ? `\n${text}` : ''}`);

/** The one JSON object the engine printed. Anything that is not its finished check or its refusal checks nothing. */
function answerOf(result: DockerResult, ctx: DockerContext): ProjectCheck {
  if (result.code >= NOT_THE_CHECK) throw notRun(result.code, failureText(result));
  if (result.stderr.trim()) ctx.err(result.stderr.trimEnd());
  const { answer, reason } = engineAnswer(result.stdout, result.code);
  if (answer) return { exit: result.code, answer };
  throw new DockerFailure(
    `The engine in Docker gave no usable answer (exit code ${result.code}: ${reason}), so nothing counts as checked. ` +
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
  await downloadMissing(ctx, [image]);
  const container = engineContainer({ cwd, mount, user: hostUser() });
  const run = ['run', '--rm', '--network', 'none', ...container, image, 'page', 'check', ...request.args];
  if (request.json) return answerOf(await ctx.docker.run(run), ctx);
  const exit = await ctx.docker.attached(run);
  if (exit >= NOT_THE_CHECK) throw notRun(exit, '');
  return { exit };
}
