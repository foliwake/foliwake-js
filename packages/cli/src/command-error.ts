// What a failed core command prints: the error of core, what to do about it, and the failure behind it for --debug.
import { localRuntime } from './local-runtime.js';
import { type CoreError, CoreFailure, toCoreFailure } from './remote/core-failure.js';
import { COMMAND } from './settings.js';
import { cliVersion } from './version.js';

/**
 * SOURCE_NOT_SYNCED, for example `page check` on a new site: nothing has been read from a source yet. A project
 * folder's pages reach the server only with `preview`; other sources are read with `source sync`.
 */
const NOT_SYNCED_HINT =
  `Pages from a project folder reach the server with \`${COMMAND} preview\` (it sends content/ and checks ` +
  `every page; \`${COMMAND} page check\` then checks what was sent). \`${COMMAND} dev\` checks the pages on ` +
  `this computer while you edit. Other sources: \`${COMMAND} source sync\`.`;

/** The lines of a core error; `origin`: the server that answered, when the command called one. */
export function errorText({ code, message, category, fields = [] }: CoreError, origin: string | undefined): string {
  const details = fields.map((field) => (field.path ? `${field.path}: ${field.message}` : field.message));
  const signIn = origin && category === 'unauthorized' ? [`Sign in with \`${COMMAND} login ${origin}\`.`] : [];
  const older =
    code === 'PROCEDURE_UNKNOWN' && origin
      ? [
          `The server is older than this CLI (@foliwake/cli ${cliVersion()}): update the server, or use ` +
            'an older @foliwake/cli that matches it (`GET /api/version` names its engine).',
        ]
      : [];
  const next = code === 'SOURCE_NOT_SYNCED' ? [NOT_SYNCED_HINT] : [];
  const lines = [`${code}: ${message}`, ...details, ...signIn, ...older, ...next];
  return [...lines, 'Run again with --debug for details.'].join('\n');
}

/** What a command threw, as a CoreFailure: the engine maps its own failures; a server's arrive as they are. */
export async function failureOf(error: unknown): Promise<CoreFailure> {
  const engine = localRuntime();
  if (error instanceof CoreFailure || !engine) return toCoreFailure(error);
  const { coreError, cause } = await engine.failure(error);
  return new CoreFailure(coreError, cause);
}

export function debugStack(failure: CoreFailure): string | undefined {
  return (failure.cause instanceof Error ? failure.cause : failure).stack;
}
