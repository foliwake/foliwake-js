// What an `asset` command did, kept while it does it, so that it is told in full however the command ends. A command
// puts its report into `AssetCommand.report` before the first change and fills it as each step is done; --json prints
// it at the end, and after an error that ended the command together with that `error`.
import type { AddedPicture } from './media/add-picture.js';
import { Unanswered, codeOf } from './media/requests.js';
import { NotReplaced } from './media/replace-guard.js';
import type { PictureUsage } from './media/usage.js';
import type { Tally } from './files/upload.js';

/** How far the work on one file is, for the report when it fails. */
export interface Progress extends Tally {
  /** What a first step already saved in the catalog, when a later step is still to come. */
  changed?: AddedPicture;
  /** The texts that are still to be set, by a step of their own. */
  notSet?: string[];
}

/** Why something failed, as --json says it. */
export interface Problem {
  problem: string;
  code?: string;
  /** `saved`: the change is saved, and no answer says what it left; `unknown`: it may be, `asset request` tells. */
  outcome?: 'saved' | 'unknown';
  request?: string;
  /** Which pages show the picture that was not replaced, as `asset usage --json` has it. */
  usage?: PictureUsage;
}

/** A file that is not done as asked; the others go on. */
export interface FailedFile extends Problem {
  file: string;
  /** The bytes sent before it failed. */
  sent: number;
  changed?: AddedPicture;
  /** The texts of the picture that are not set, or not known to be. */
  notSet?: string[];
}

/** The report of work on several files. */
export interface FileReport<T> {
  added: T[];
  failed?: FailedFile[];
  /** The files after the one whose failure ended the command. */
  notTried?: string[];
}

export function problemOf(problem: string, error: unknown): Problem {
  if (error instanceof NotReplaced) return { problem, code: error.code, usage: error.usage };
  const code = codeOf(error);
  const open = error instanceof Unanswered ? { outcome: error.outcome, request: error.request } : {};
  return { problem, ...(code === null ? {} : { code }), ...open };
}

/** An error that ends the command and whose reason was printed already. */
export class EndedCommand extends Error {
  constructor(readonly problem: Problem) {
    super(problem.problem);
  }
}
