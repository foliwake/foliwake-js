// The codes of the server's answer in words. A newer server may send one that this command does not know: it is shown
// as it is, and never takes the words, or the advice, of another one.

/** What stands for a code without words here. */
export const unknownCode = (code: string): string => `${code} (this command does not know it: update the CLI)`;

export const isKnown = (table: Readonly<Record<string, unknown>>, code: string): boolean => Object.hasOwn(table, code);

/** The entry of a code; for an unknown one, what `otherwise` makes of the code as it is shown. */
export function wordsOf<T>(table: Readonly<Record<string, T>>, code: string, otherwise: (shown: string) => T): T {
  return isKnown(table, code) ? (table[code] as T) : otherwise(unknownCode(code));
}

/** The text of a code. */
export const textOf = (table: Readonly<Record<string, string>>, code: string): string =>
  wordsOf(table, code, (shown) => shown);
