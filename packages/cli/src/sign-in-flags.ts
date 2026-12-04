// The flag of every command that may sign this computer in (`login`, `create`, `connect`).
import { Flags } from '@oclif/core';

/** `--insecure-storage` (the name `gh` uses): the 0600 file even where a system keychain works. */
export const insecureStorageFlag = () =>
  Flags.boolean({
    description:
      'keep the token of a sign-in in a 0600 file even when a system keychain works (without one, the file is ' +
      'used anyway)',
  });
