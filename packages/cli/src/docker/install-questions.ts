// What `foliwake docker install` asks in a terminal: only what has no good default (the e-mail address), then once
// whether to change the rest, which it shows. Changing asks for everything the flags left open, but not again for what
// was answered a moment ago.
import { askerOf } from './asker.js';
import type { Asker, DockerContext } from './context.js';
import {
  type InstallPlan,
  type InstallRequest,
  type PlanContext,
  type StoragePlan,
  planInstall,
  shownAddress,
} from './install-plan.js';

/** The same questions; the answers of the first round are given again in the second, each once. */
class TwoRounds {
  readonly #answers = new Map<string, unknown>();
  readonly #said = new Set<string>();
  #isSecond = false;

  constructor(private readonly ctx: DockerContext) {}

  startSecond(): void {
    this.#isSecond = true;
  }

  context(): DockerContext {
    return { ...this.ctx, asker: this.asker(), err: (line) => this.sayOnce(line) };
  }

  private asker(): Asker {
    const asker = askerOf(this.ctx);
    return {
      intro: (title) => asker.intro(title),
      note: (title, lines) => asker.note(title, lines),
      text: (message, options) => this.answer(message, () => asker.text(message, options)),
      secret: (message, options) => this.answer(message, () => asker.secret(message, options)),
      select: (message, choices, initial) => this.answer(message, () => asker.select(message, choices, initial)),
      confirm: (message, initial) => this.answer(message, () => asker.confirm(message, initial)),
    };
  }

  private async answer<T>(message: string, ask: () => Promise<T>): Promise<T> {
    if (this.#isSecond && this.#answers.has(message)) {
      const given = this.#answers.get(message) as T;
      this.#answers.delete(message);
      return given;
    }
    const given = await ask();
    if (!this.#isSecond) this.#answers.set(message, given);
    return given;
  }

  private sayOnce(line = ''): void {
    if (this.#said.has(line)) return;
    this.#said.add(line);
    this.ctx.err(line);
  }
}

function tracesWords({ jaeger, otlp }: InstallPlan): string {
  if (jaeger) return `Jaeger at http://127.0.0.1:${jaeger.port}`;
  return otlp ? `sent to ${shownAddress(otlp.endpoint)}` : 'off';
}

const LOOPBACK = new Set(['127.0.0.1', '::1']);
const ANY_ADDRESS = new Set(['0.0.0.0', '::']);

const published = (bind: string, port: number): string => `${bind.includes(':') ? `[${bind}]` : bind}:${port}`;

/** Who reaches the server, and at which port when the address does not say it (a proxy needs it). */
function reachWords({ bind, port, publicOrigin }: InstallPlan): string {
  const isPlain = bind === '127.0.0.1' && publicOrigin === `http://localhost:${port}`;
  if (isPlain) return 'from this computer only';
  const where = published(bind, port);
  if (LOOPBACK.has(bind)) return `from this computer only, at ${where}`;
  return ANY_ADDRESS.has(bind) ? `from everywhere, at ${where}` : `at ${where}`;
}

/** The storage; with S3 also what the server makes there, which may cost money. */
function storageLines(storage: StoragePlan): Array<[string, string]> {
  if (storage.kind === 'volume') return [['Sites', 'in a Docker volume of this computer']];
  const made = storage.createBuckets ? 'the server creates them' : 'you create them';
  return [
    ['Sites', `at ${shownAddress(storage.endpoint)}, region ${storage.region}`],
    ['Buckets', `${storage.bucket}; ${made}`],
  ];
}

/** What was decided, for a person who may never have thought about it; no secret. */
export function planLines(plan: InstallPlan): string[] {
  const { name, bind, publicOrigin, domain, storage, cache } = plan;
  const lines: Array<[string, string]> = [
    ['Name', name],
    ['Address', publicOrigin],
    ...(domain ? [['Domain', `<site>.live.${domain}`] as [string, string]] : []),
    ['Reachable', reachWords(plan)],
    ...storageLines(storage),
    ['Traces', tracesWords(plan)],
  ];
  if (cache?.cachePort) lines.push(['Cache', `Varnish at ${published(bind, cache.cachePort)}`]);
  return lines.map(([what, value]) => `${what.padEnd(11)}${value}`);
}

/** The plan of an install; in a terminal the defaults are shown and may be changed. `isAgreed` (--yes): not asked. */
export async function agreedPlan(
  ctx: DockerContext,
  request: InstallRequest,
  { isAgreed = false }: { isAgreed?: boolean | undefined } = {},
): Promise<InstallPlan> {
  if (!ctx.interactive || isAgreed) return planInstall(ctx, request);
  const rounds = new TwoRounds(ctx);
  let hasDefaults = false;
  const first: PlanContext = { ...rounds.context(), onDefault: () => (hasDefaults = true) };
  const plan = await planInstall(first, request);
  if (!hasDefaults) return plan;
  const asker = askerOf(ctx);
  asker.note('Your server', planLines(plan));
  if (!(await asker.confirm('Change any of this?', false))) return plan;
  rounds.startSecond();
  return planInstall({ ...rounds.context(), isChanging: true }, request);
}
