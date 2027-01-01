// One word of a command that is printed for a person to copy into a shell.
const PLAIN = /^[\w@%+=:,./-]+$/;

/** `word` as it is, or in single quotes when a shell would read it as something else. */
export const shellWord = (word: string): string => (PLAIN.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
