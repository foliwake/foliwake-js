// The compressor the format's writer half calls. The copied modules (format/) name it, but a reader never
// compresses: this stub stands in for the dependency, so the package does not ship one.
export function deflateSync(bytes: Uint8Array, options: { level: number; mem: number }): Uint8Array {
  throw new Error(`the browser reader writes no files (${bytes.length} bytes, level ${options.level})`);
}
