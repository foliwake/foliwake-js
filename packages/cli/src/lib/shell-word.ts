/** ` --server <origin>`: a printed command that is meant for one server names it. Nothing when it is not known. */
export const onServer = (origin: string | null): string => (origin === null ? '' : ` --server ${shellWord(origin)}`);

/** A word for a POSIX shell: as it is when that is safe, else in single quotes. */
export function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}
