// One byte range of a file, as RFC 9110 §14 reads a `Range: bytes=…` value: `a-b`, `a-` or the last `n` bytes (`-n`).
// Anything else (several ranges, another unit, b before a) is no range that an origin honours: the whole file is
// meant. Ported from the engine's src/store/byte-ranges.ts of packages/versioned-repository (foliwake/foliwake), which
// this package cannot import; only what `dev --remote` needs. Keep them in step.

/** What one `Range` value asks of a file of a known size. */
export type ByteRangeAnswer =
  { kind: 'whole' } | { kind: 'range'; start: number; end: number } | { kind: 'unsatisfiable' };

/** The one-range forms; the unit is case-insensitive (RFC 9110 §14.1). */
const ONE_BYTE_RANGE = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/i;

/** One range as asked, in exact integers: offsets of any length keep their order. */
type AskedRange = { kind: 'from'; first: bigint; last: bigint | null } | { kind: 'suffix'; length: bigint };

const UNSATISFIABLE: ByteRangeAnswer = { kind: 'unsatisfiable' };

/** The one range `value` asks for; null for no value, another form, or a last byte before the first. */
function parseOneRange(value: string | undefined): AskedRange | null {
  const match = value === undefined ? null : ONE_BYTE_RANGE.exec(value);
  if (!match) return null;
  const [, first, last, suffixLength] = match;
  if (suffixLength !== undefined) return { kind: 'suffix', length: BigInt(suffixLength) };
  const asked: AskedRange = { kind: 'from', first: BigInt(first), last: last === '' ? null : BigInt(last) };
  return asked.last !== null && asked.last < asked.first ? null : asked;
}

/** `value` in the one form that every origin reads alike, or null when it is not one range. */
export function normalizedByteRange(value: string | undefined): string | null {
  const asked = parseOneRange(value);
  if (asked === null) return null;
  if (asked.kind === 'suffix') return `bytes=-${asked.length}`;
  return `bytes=${asked.first}-${asked.last ?? ''}`;
}

/** The length of a range with both ends as it was sent, before the size of a file cuts it; null for any other form. */
export function closedRangeLength(value: string | undefined): bigint | null {
  const asked = parseOneRange(value);
  if (asked?.kind !== 'from' || asked.last === null) return null;
  return asked.last - asked.first + 1n;
}

function fromStart(first: bigint, last: bigint | null, size: number): ByteRangeAnswer {
  const total = BigInt(size);
  if (first >= total) return UNSATISFIABLE;
  const end = last === null || last >= total ? size - 1 : Number(last);
  return { kind: 'range', start: Number(first), end };
}

function suffix(length: bigint, size: number): ByteRangeAnswer {
  if (length === 0n || size === 0) return UNSATISFIABLE;
  const start = length >= BigInt(size) ? 0 : size - Number(length);
  return { kind: 'range', start, end: size - 1 };
}

/** The range `value` asks of a file of `size` bytes; no value, or a form not honoured, is the whole. */
export function resolveByteRange(value: string | undefined, size: number): ByteRangeAnswer {
  const asked = parseOneRange(value);
  if (asked === null) return { kind: 'whole' };
  if (asked.kind === 'suffix') return suffix(asked.length, size);
  return fromStart(asked.first, asked.last, size);
}
