// Key parts, as a caller passes them, to ranges of encoded keys. The bytes of every part come from the format's own
// code (format/keys.ts), so a range can never be encoded differently from the keys in the file.
import { invalidArgument, publicError } from './errors.js';
import { MAX_KEY_BYTES } from './format/constants.js';
import { encodedKeyProblem } from './format/key-check.js';
import { compareBytes, encodeKey, type KeyValue } from './format/keys.js';
import type { KeyComponent } from './format/meta.js';
import { keyPrefix, keyTextPrefix } from './key-prefix.js';
import type { KeyParts, LookupKey, PrefixOptions, ScanOptions } from './types.js';

type KeySpec = readonly KeyComponent[];

/** Keys from `low`, inclusive, to `high`, exclusive; `high` null: to the end of the file. */
export interface KeyRange {
  low: Uint8Array;
  high: Uint8Array | null;
}

const NO_BYTES = new Uint8Array(0);
const CURSOR_PREFIX = 'k1.';
const CURSOR = /^k1\.([A-Za-z0-9_-]+)$/;

function checkParts(spec: KeySpec, parts: KeyParts, where: string): void {
  if (!Array.isArray(parts)) throw invalidArgument(`${where} must be a list of key parts`);
  if (parts.length > spec.length) throw invalidArgument(`${where} has more parts than the key (${spec.length})`);
  if (parts.some((part) => part === null || part === undefined)) throw invalidArgument(`${where} has an empty part`);
}

/** Runs the format's encoder; what it refuses is a refused argument. */
function encoded(encode: () => Uint8Array): Uint8Array {
  try {
    return encode();
  } catch (error) {
    throw publicError(error);
  }
}

/** A key as stored, as an iteration gave it. */
function storedKey(spec: KeySpec, key: Uint8Array): Uint8Array {
  const hasLength = key.length >= 1 && key.length <= MAX_KEY_BYTES;
  if (!hasLength || encodedKeyProblem(spec, key) !== null) throw invalidArgument('not an encoded key of this file');
  // A copy: the caller may reuse its buffer while the lookup waits.
  return new Uint8Array(key);
}

/** The encoded key of a lookup: all parts of the key, or the key as stored. */
export function fullKey(spec: KeySpec, key: LookupKey): Uint8Array {
  if (key instanceof Uint8Array) return storedKey(spec, key);
  checkParts(spec, key, 'key');
  if (key.length < spec.length) throw invalidArgument(`key needs all ${spec.length} parts, got ${key.length}`);
  return encoded(() => encodeKey(spec, key));
}

function leadingBytes(spec: KeySpec, parts: KeyParts): Uint8Array {
  return encoded(() => keyPrefix(spec, parts));
}

/** The first byte string behind every one that begins with `prefix`; null when there is none. */
function behindPrefix(prefix: Uint8Array): Uint8Array | null {
  let length = prefix.length;
  while (length > 0 && prefix[length - 1] === 0xff) length -= 1;
  if (length === 0) return null;
  const out = prefix.slice(0, length);
  out[length - 1]! += 1;
  return out;
}

/** The first byte string behind `key`. */
function behindKey(key: Uint8Array): Uint8Array {
  const out = new Uint8Array(key.length + 1);
  out.set(key);
  return out;
}

function later(a: Uint8Array, b: Uint8Array): Uint8Array {
  return compareBytes(a, b) >= 0 ? a : b;
}

/** The range of `scan`. */
export function scanRange(spec: KeySpec, { from, to }: Pick<ScanOptions, 'from' | 'to'>): KeyRange {
  if (from !== undefined) checkParts(spec, from, 'from');
  if (to !== undefined) checkParts(spec, to, 'to');
  return {
    low: from === undefined ? NO_BYTES : leadingBytes(spec, from),
    // No parts name no key to end before.
    high: to === undefined || to.length === 0 ? null : leadingBytes(spec, to),
  };
}

/** The range of `prefix`. */
export function prefixRange(spec: KeySpec, parts: KeyParts, options: PrefixOptions): KeyRange {
  checkParts(spec, parts, 'prefix');
  const { from, startsWith } = options;
  if (startsWith !== undefined) {
    if (from !== undefined) throw invalidArgument('from and startsWith do not go together');
    if (typeof startsWith !== 'string') throw invalidArgument('startsWith must be text');
    const low = encoded(() => keyTextPrefix(spec, parts, startsWith));
    return { low, high: behindPrefix(low) };
  }
  const prefix = leadingBytes(spec, parts);
  const high = parts.length === spec.length ? behindKey(prefix) : behindPrefix(prefix);
  if (from === undefined) return { low: prefix, high };
  if (!Array.isArray(from)) throw invalidArgument('from must be a list of key parts');
  const bound: readonly KeyValue[] = [...parts, ...from];
  checkParts(spec, bound, 'from');
  return { low: leadingBytes(spec, bound), high };
}

/** A cursor that stands behind `key`. */
export function cursorBehind(key: Uint8Array): string {
  const text = btoa(String.fromCharCode(...key));
  return CURSOR_PREFIX + text.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function cursorKey(cursor: string): Uint8Array {
  const match = typeof cursor === 'string' ? CURSOR.exec(cursor) : null;
  const invalid = invalidArgument('after is not a cursor of this reader');
  if (match === null) throw invalid;
  let text: string;
  try {
    text = atob(match[1]!.replaceAll('-', '+').replaceAll('_', '/'));
  } catch {
    throw invalid;
  }
  if (text.length < 1 || text.length > MAX_KEY_BYTES) throw invalid;
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

/** What is left of `range` behind a cursor. */
export function rangeAfter(range: KeyRange, after: string | undefined): KeyRange {
  if (after === undefined) return range;
  return { low: later(range.low, behindKey(cursorKey(after))), high: range.high };
}

/** True when `key` is at or behind the end of `range`. */
export function isPast(range: KeyRange, key: Uint8Array): boolean {
  return range.high !== null && compareBytes(key, range.high) >= 0;
}
