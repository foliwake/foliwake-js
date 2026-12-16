// Pointer files (file-layer §4), ported from the engine's src/files/pointer.ts (foliwake/foliwake): `<file>.ptr`
// stands for a blob already in the site's store. It names the bytes only: their SHA-256, their size and their media
// type. A pointer is at most 1 KiB of canonical JSON (sorted keys, no spaces) with one trailing newline; any other
// spelling is refused, with the engine's code and wording. Keep both in step.
import { open } from 'node:fs/promises';

import type { DataFormat } from './data-kinds.js';
import { pointedFormatOf } from './data-paths.js';

/** The schema a pointer names. */
export const POINTER_SCHEMA = 'foliwake-pointer/1';
/** The largest pointer file. */
export const POINTER_MAX_BYTES = 1024;

/** What a pointer says of the blob it stands for. */
export interface Pointer {
  sha256: string;
  bytes: number;
  type: string;
}

/** Why a pointer file is refused: the engine's code, a plain message and how to fix it. */
export interface PointerProblem {
  code: 'CONTENT_POINTER_INVALID';
  message: string;
  fix: string;
}

export type ParsedPointer = { ok: true; pointer: Pointer } | ({ ok: false } & PointerProblem);

const SHA256_HEX = /^[0-9a-f]{64}$/;
const FIELDS = ['bytes', 'schema', 'sha256', 'type'];
const NOT_CANONICAL = 'is not written as `foliwake asset add` writes it (canonical JSON, one trailing newline)';
/** The engine's own CLI, which writes pointers (`asset add`); @foliwake/cli has no such command. */
export const ENGINE_CLI = 'the Foliwake engine CLI (`foliwake asset add <file>`, not part of @foliwake/cli)';
const REWRITE_FIX = `Write the pointer again with ${ENGINE_CLI}; do not edit it by hand.`;

/** The bytes of a pointer file: canonical JSON (keys sorted) and one trailing newline. */
export function pointerBytes(pointer: Pointer): Buffer {
  const fields = [
    `"bytes":${pointer.bytes}`,
    `"schema":${JSON.stringify(POINTER_SCHEMA)}`,
    `"sha256":${JSON.stringify(pointer.sha256)}`,
    `"type":${JSON.stringify(pointer.type)}`,
  ];
  return Buffer.from(`{${fields.join(',')}}\n`, 'utf8');
}

const invalid = (label: string, why: string): ParsedPointer => ({
  ok: false,
  code: 'CONTENT_POINTER_INVALID',
  message: `Pointer ${label} ${why}.`,
  fix: REWRITE_FIX,
});

function parsedJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasExactlyTheFields = (value: Record<string, unknown>): boolean =>
  Object.keys(value).sort().join(',') === FIELDS.join(',');

// Why the fields of a parsed record do not make a pointer; null when they do.
function fieldProblem(value: Record<string, unknown>): string | null {
  if (!hasExactlyTheFields(value)) return `must have exactly the fields ${FIELDS.join(', ')}`;
  if (value.schema !== POINTER_SCHEMA) return `names schema ${JSON.stringify(value.schema)}, not ${POINTER_SCHEMA}`;
  if (typeof value.sha256 !== 'string' || !SHA256_HEX.test(value.sha256)) {
    return 'has no sha256 of 64 lowercase hex digits';
  }
  if (!Number.isSafeInteger(value.bytes) || (value.bytes as number) < 1) return 'has no size of at least one byte';
  if (typeof value.type !== 'string' || value.type === '') return 'has no media type';
  return null;
}

/**
 * Reads a pointer file's bytes; `label` names it in a message. Exactly the four fields, and exactly the canonical
 * bytes the writer makes (no other order, spacing, duplicate key or missing newline): one pointer, one byte string.
 */
export function parsePointer(bytes: Uint8Array, label: string): ParsedPointer {
  if (bytes.byteLength > POINTER_MAX_BYTES) return invalid(label, `is larger than ${POINTER_MAX_BYTES} bytes`);
  const value = parsedJson(bytes);
  if (!isRecord(value)) return invalid(label, 'is not a JSON object');
  const problem = fieldProblem(value);
  if (problem) return invalid(label, problem);
  const pointer = { sha256: value.sha256 as string, bytes: value.bytes as number, type: value.type as string };
  if (!pointerBytes(pointer).equals(bytes)) return invalid(label, NOT_CANONICAL);
  return { ok: true, pointer };
}

/** At most POINTER_MAX_BYTES + 1 bytes of the file: one more than a pointer may have tells it is too large. */
async function boundedRead(file: string): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const bytes = Buffer.alloc(POINTER_MAX_BYTES + 1);
    let filled = 0;
    for (;;) {
      const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, filled);
      if (bytesRead === 0 || filled + bytesRead === bytes.length) return bytes.subarray(0, filled + bytesRead);
      filled += bytesRead;
    }
  } finally {
    await handle.close();
  }
}

/** A pointer file read for the data path it stands for: its pointer and format; or why it is refused. */
export type PointerFor = { ok: true; pointer: Pointer; format: DataFormat } | ({ ok: false } & PointerProblem);

function typeProblem(pointer: Pointer, format: DataFormat, label: string): PointerProblem | null {
  if (pointer.type === format.contentType) return null;
  const expected = `${format.ext} file must be ${JSON.stringify(format.contentType)}`;
  const message = `Pointer ${label} names type ${JSON.stringify(pointer.type)}; the type of a ${expected}.`;
  return { code: 'CONTENT_POINTER_INVALID', message, fix: REWRITE_FIX };
}

/**
 * The engine's one check of a pointer file (`readPointerFor`): the path it stands for names a data kind, the file is
 * a canonical pointer, and its type is that format's.
 */
export async function readPointerFor(pointerFile: string, dataPath: string, label: string): Promise<PointerFor> {
  const format = pointedFormatOf(dataPath);
  if (format === null) {
    const message = `${label} stands for no data file kind.`;
    return { ok: false, code: 'CONTENT_POINTER_INVALID', message, fix: REWRITE_FIX };
  }
  const parsed = parsePointer(await boundedRead(pointerFile), label);
  if (!parsed.ok) return parsed;
  const problem = typeProblem(parsed.pointer, format, label);
  return problem ? { ok: false, ...problem } : { ok: true, pointer: parsed.pointer, format };
}
