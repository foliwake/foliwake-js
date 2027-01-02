// A part of the engine's src/files/limits.ts, taken by tools/svg-check-sync.mjs.

const MB = 1024 * 1024;

/** The largest SVG picture on every site: its text is read in one call, and a browser draws it from that text. */
export const SVG_MAX_BYTES = 5 * MB;

/** A size in megabytes for a message: one decimal, e.g. `6.2 MB`. */
export function megabytes(bytes: number): string {
  const value = bytes / MB;
  return `${Number.isInteger(value) ? value : value.toFixed(1)} MB`;
}
