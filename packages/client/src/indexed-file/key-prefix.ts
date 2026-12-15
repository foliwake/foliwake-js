// The bytes that every key with some leading parts begins with. The format's encoder takes whole keys only, so the
// rule for part of a key is written here: each part's bytes come from the format's code, checked against the file's
// own key spec, and only the joining of a composite key (the contract's section 4.3) is repeated.
import { invalidArgument } from './errors.js';
import { MAX_KEY_BYTES } from './format/constants.js';
import { componentBytes, encodeKey, type KeyValue } from './format/keys.js';
import type { KeyComponent } from './format/meta.js';

type KeySpec = readonly KeyComponent[];

/** A string part of a composite key without its end: 0x00 is written 0x00 0xFF. */
function openStringPart(bytes: Uint8Array): number[] {
  return Array.from(bytes).flatMap((byte) => (byte === 0 ? [0x00, 0xff] : [byte]));
}

/** What ends a string part of a composite key. */
const STRING_END = [0x00, 0x01];

function partBytes(component: KeyComponent, value: KeyValue): Uint8Array {
  return componentBytes(component, value, `key component "${component.name}"`);
}

function wholePart(component: KeyComponent, value: KeyValue): number[] {
  const bytes = partBytes(component, value);
  return component.type === 'string' ? [...openStringPart(bytes), ...STRING_END] : Array.from(bytes);
}

function checkedPrefix(bytes: ArrayLike<number>): Uint8Array {
  if (bytes.length > MAX_KEY_BYTES) throw invalidArgument(`a key prefix is longer than ${MAX_KEY_BYTES} bytes`);
  return Uint8Array.from(bytes);
}

function leadingParts(spec: KeySpec, parts: readonly KeyValue[]): number[] {
  return parts.flatMap((value, i) => wholePart(spec[i]!, value));
}

/** The bytes every key with these leading parts begins with; all parts give the key itself. */
export function keyPrefix(spec: KeySpec, parts: readonly KeyValue[]): Uint8Array {
  if (parts.length === spec.length) return encodeKey(spec, parts);
  return checkedPrefix(leadingParts(spec, parts));
}

/** The same when the next part, a string, begins with `text`. */
export function keyTextPrefix(spec: KeySpec, parts: readonly KeyValue[], text: string): Uint8Array {
  const component = spec[parts.length];
  if (component?.type !== 'string') throw invalidArgument('startsWith needs a string key part after the prefix');
  const bytes = partBytes(component, text);
  // A key of one string part is its text as it is.
  if (spec.length === 1) return checkedPrefix(bytes);
  return checkedPrefix([...leadingParts(spec, parts), ...openStringPart(bytes)]);
}
