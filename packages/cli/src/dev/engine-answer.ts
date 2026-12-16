// What the engine's `page check --json` printed in the container, accepted only when it is exactly one of its two
// answers and agrees with the exit code: a finished check (`content.validate` of core; exit 0 without errors, 1 with),
// or a refusal (`{ "error": { "code", "message" } }`, exit 1). Everything else is no answer, so that nothing doubtful
// passes for a check.

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

const isTextOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

/** One diagnostic of a check, as the contract declares it: what is wrong, how bad, where, and how to fix it. */
const isDiagnostic = (value: unknown): value is Json =>
  isObject(value) &&
  isText(value.code) &&
  isText(value.message) &&
  typeof value.file === 'string' &&
  isCount(value.line) &&
  isCount(value.column) &&
  [value.component, value.field, value.fix].every(isTextOrNull) &&
  (value.severity === 'error' || value.severity === 'warning');

/** Why a finished check cannot be trusted, or null. */
function checkProblem({ pages, errors, warnings, provisional, diagnostics }: Json, exit: number): string | null {
  if (![pages, errors, warnings].every(isCount) || typeof provisional !== 'boolean') return 'its counts are incomplete';
  if (!Array.isArray(diagnostics) || !diagnostics.every(isDiagnostic)) return 'its diagnostics are malformed';
  const count = (severity: string): number => diagnostics.filter((each: Json) => each.severity === severity).length;
  if (count('error') !== errors || count('warning') !== warnings) return 'its counts and diagnostics disagree';
  return exit === (errors === 0 ? 0 : 1) ? null : 'its counts and exit code disagree';
}

/** Why a refusal cannot be passed on as it is, or null. */
function refusalProblem({ error }: Json, exit: number): string | null {
  if (!isObject(error) || !isText(error.message)) return 'its error has no message';
  if (!isText(error.code)) return `its error has no code: ${error.message}`;
  return exit === 1 ? null : `its exit code is not the one of a refusal: ${error.code}: ${error.message}`;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The engine's answer, or why there is none. */
export function engineAnswer(stdout: string, exit: number): { answer?: object; reason?: string } {
  const answer = parsed(stdout);
  if (!isObject(answer)) return { reason: 'it printed no JSON object' };
  const refused = 'error' in answer;
  if (refused && Object.keys(answer).length > 1) return { reason: 'it is a result and a refusal at once' };
  const problem = refused ? refusalProblem(answer, exit) : checkProblem(answer, exit);
  return problem === null ? { answer } : { reason: problem };
}
