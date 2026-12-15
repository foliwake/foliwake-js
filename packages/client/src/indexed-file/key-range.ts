// Key parts, as a caller passes them, to ranges of encoded keys. The bytes of every part come from the format's own
// encoder (format/keys.ts), so a range can never be encoded differently from the keys in the file.
import { invalidArgument, publicError } from './errors.js';
import { MAX_KEY_BYTES } from './format/constants.js';
import { compareBytes, encodeKey, type KeyValue } from './format/keys.js';
import type { KeyComponent } from './format/meta.js';
import type { KeyParts, PrefixOptions, ScanOptions } from './types.js';

type KeySpec = readonly KeyComponent[];

/** Keys from `low`, inclusive, to `high`, exclusive; `high` null: to the end of the file. */
export interface KeyRange {
  low: Uint8Array;
  high: Uint8Array | null;
}

const NO_BYTES = new Uint8Array(0);
/** An empty string part after others is only its end mark, `00 01`. */
const END_MARK_BYTES = 2;
const CURSOR_PREFIX = 'k1.';
const CURSOR = /^k1\.([A-Za-z0-9_-]+)$/;

function checkParts(spec: KeySpec, parts: KeyParts, where: string): void {
  if (!Array.isArray(parts)) throw invalidArgument(`${where} must be a list of key parts`);
  if (parts.length > spec.length) throw invalidArgument(`${where} has more parts than the key (${spec.length})`);
  if (parts.some((part) => part === null || part === undefined)) throw invalidArgument(`${where} has an empty part`);
}

function encode(spec: KeySpec, parts: KeyParts): Uint8Array {
  try {
    return encodeKey(spec, parts);
  } catch (error) {
    throw publicError(error);
  }
}

/** The encoded key of `parts`, which must be all parts of the key. */
export function fullKey(spec: KeySpec, parts: KeyParts): Uint8Array {
  checkParts(spec, parts, 'key');
  if (parts.length < spec.length) throw invalidArgument(`key needs all ${spec.length} parts, got ${parts.length}`);
  return encode(spec, parts);
}

/** A string part that can follow the parts of `spec`: the encoder then writes them as parts of a longer key. */
function tailAfter(spec: KeySpec): KeyComponent {
  const taken = new Set(spec.flatMap((part) => (part.type === 'geo' ? [part.name, part.lat, part.lng] : [part.name])));
  let name = 'tail';
  while (taken.has(name)) name += '-';
  return { name, type: 'string' };
}

/** The bytes every key with these leading parts begins with. All parts: the key itself. */
function leadingBytes(spec: KeySpec, parts: KeyParts): Uint8Array {
  if (parts.length === 0) return NO_BYTES;
  if (parts.length === spec.length) return encode(spec, parts);
  const leading = spec.slice(0, parts.length);
  const bytes = encode([...leading, tailAfter(leading)], [...parts, '']);
  return bytes.subarray(0, bytes.length - END_MARK_BYTES);
}

/** The bytes every key begins with whose leading parts are `parts` and whose next part begins with `text`. */
function textPrefixBytes(spec: KeySpec, parts: KeyParts, text: string): Uint8Array {
  const component = spec[parts.length];
  if (component?.type !== 'string') throw invalidArgument('startsWith needs a string key part after the prefix');
  if (typeof text !== 'string') throw invalidArgument('startsWith must be text');
  if (text === '') return leadingBytes(spec, parts);
  if (spec.length === 1) return encode(spec, [text]);
  const bytes = leadingBytes([...spec.slice(0, parts.length + 1), tailAfter(spec)], [...parts, text]);
  return bytes.subarray(0, bytes.length - END_MARK_BYTES);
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
    const low = textPrefixBytes(spec, parts, startsWith);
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
