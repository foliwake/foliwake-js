import { Errors } from '@oclif/core';
import type { CoreCaller, CoreInput, CoreOutput } from '@foliwake/core-contract';
import { CoreFailure } from '../remote/core-failure.js';

export const older = 'This server does not support the redirects commands.';
export function refuse(message: string): never {
  throw new Errors.CLIError(message, { exit: 1 });
}

export async function supported<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof CoreFailure && error.coreError.code === 'PROCEDURE_UNKNOWN') {
      const unsupported = new Errors.CLIError(older, { exit: 1 });
      unsupported.cause = error;
      throw unsupported;
    }
    throw error;
  }
}

interface Page {
  total: number;
  cursor: string | null;
}

const FIRST_WORD_AFTER_MS = 2_000;
const NEXT_WORD_AFTER_MS = 30_000;

/**
 * Says on stderr what a long read is doing and how far it is: once after two seconds, then every thirty.
 * Never for each page, and never on stdout, which may hold the JSON answer.
 */
function progress(what: string, total: number, started: number) {
  let due = started + FIRST_WORD_AFTER_MS;
  const count = (rows: number) => rows.toLocaleString('en-US');
  return (rows: number) => {
    if (Date.now() < due) return;
    due = Date.now() + NEXT_WORD_AFTER_MS;
    process.stderr.write(`Reading ${what}, ${count(rows)} of ${count(total)} rows\n`);
  };
}

/** Bind every continuation to the first answer. Never present partial output as a complete review. */
export async function collect<P extends Page, T>(
  read: (cursor?: string) => Promise<P>,
  items: (page: P) => T[],
  pin: (page: P) => unknown[],
  complete: boolean,
  what: string,
): Promise<P> {
  const started = Date.now();
  const first = await supported(() => read());
  const rows = items(first);
  if (!Array.isArray(rows)) refuse('The server did not return the redirect rows.');
  const key = JSON.stringify(pin(first));
  let page = first;
  const seen = new Set<string>();
  const say = progress(what, first.total, started);
  while (true) {
    const { cursor, total } = page;
    if (!Number.isSafeInteger(total) || total !== first.total || total < rows.length) {
      refuse('The server returned an incomplete list of redirects.');
    }
    if (cursor === null) {
      if (rows.length !== total) refuse('The list of redirects ended early.');
      return { ...first, cursor };
    }
    if (!cursor || seen.has(cursor) || !items(page).length || rows.length === total)
      refuse('Invalid redirects cursor.');
    if (!complete) return first;
    seen.add(cursor);
    say(rows.length);
    page = await supported(() => read(cursor));
    if (JSON.stringify(pin(page)) !== key) refuse('The redirects changed. Run the command again.');
    const next = items(page);
    if (!Array.isArray(next) || !next.length) refuse('The server returned an empty continuation.');
    rows.push(...next);
  }
}

export function check(core: CoreCaller, input: CoreInput<'redirects.check'>, complete: boolean) {
  return collect(
    async (cursor) => {
      const page = await core.redirects.check({ ...input, cursor });
      if (!page.fingerprint || !page.problems) refuse(older);
      return page;
    },
    (page) => page.problems,
    (page) => [page.release, page.fingerprint],
    complete,
    'the check of the redirects',
  );
}

export function list(core: CoreCaller, input: CoreInput<'redirects.list'>, complete: boolean) {
  return collect(
    (cursor) => core.redirects.list({ ...input, cursor }),
    (page) => page.rows,
    (page) => [page.live, page.preview],
    complete,
    'the list of redirects',
  );
}

type Batch = CoreOutput<'redirects.testBatch'>;
type Target = Omit<CoreInput<'redirects.testBatch'>, 'addresses'>;

function* batches(target: Target, paths: string[]) {
  const base = Buffer.byteLength(JSON.stringify({ ...target, addresses: [] }));
  let bytes = base;
  let addresses: string[] = [];
  for (const path of paths) {
    const size = Buffer.byteLength(JSON.stringify(path));
    if (base + size > 1_000_000) refuse('One address is too large for this request.');
    if (addresses.length === 1000 || bytes + size + (addresses.length ? 1 : 0) > 1_000_000) {
      yield { ...target, addresses };
      addresses = [];
      bytes = base;
    }
    bytes += size + (addresses.length ? 1 : 0);
    addresses.push(path);
  }
  yield { ...target, addresses };
}

export async function testPaths(core: CoreCaller, target: Target, paths: string[]): Promise<Batch> {
  let release: string | undefined;
  const answers: Batch['answers'] = [];
  for (const input of batches(target, paths)) {
    const page = await supported(() => core.redirects.testBatch(input));
    release ??= page.release;
    if (!release || page.release !== release || page.answers.some((answer) => answer.release !== release)) {
      refuse('The release changed while testing addresses. Run the command again.');
    }
    if (page.answers.length !== input.addresses.length) refuse('The server did not answer every address.');
    answers.push(...page.answers);
  }
  if (!release) refuse('The server did not identify the release.');
  return { release, answers };
}
