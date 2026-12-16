// A publication of pages on the live code (`channels.publish`, `channels.unpublish`): sent once and followed to its
// end. When the server does not say how it ended, the outcome is unknown, never a refusal.
import type { CoreCaller, Operation } from './core-types.js';
import { waitForCommit } from './remote/wait-slices.js';
import { COMMAND } from './settings.js';
import { OutcomeUnknown, isUndecided } from './step-answer.js';

const C = COMMAND;
const DECIDED: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled']);

function unknown(reason: string, operation: Operation | null): OutcomeUnknown {
  const look = operation ? `\`${C} operation get ${operation.id}\`` : `\`${C} operation list\``;
  return new OutcomeUnknown(
    [
      `The server did not say whether live changed (${reason}): outcome unknown.`,
      `${look} and \`${C} site status\` show what it did. Look at them before you run this command again.`,
    ].join('\n'),
    operation,
  );
}

const coreErrorOf = (error: unknown): { code: string; message: string } | undefined =>
  (error as { coreError?: { code: string; message: string } }).coreError;

/** The finished operation; throws OutcomeUnknown when its end is not known, and a refusal of the request as it is. */
export async function followPublication(core: CoreCaller, send: () => Promise<Operation>): Promise<Operation> {
  const accepted = await send().catch((error: unknown) => {
    const coreError = coreErrorOf(error);
    if (!coreError || !isUndecided(coreError.code)) throw error;
    throw unknown(`${coreError.code}: ${coreError.message}`, null);
  });
  const finished = await waitForCommit(core, accepted).catch((error: unknown) => {
    const coreError = coreErrorOf(error);
    if (!coreError) throw error;
    throw unknown(`${coreError.code}: ${coreError.message}`, accepted);
  });
  if (!DECIDED.has(finished.state)) throw unknown(`its operation is ${finished.state}`, finished);
  return finished;
}
