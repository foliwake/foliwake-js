// What an `asset` command did, kept while it does it, so that it is told in full however the command ends. A command
// puts its report into `AssetCommand.report` before the first change and fills it as each step is done; --json prints
// it at the end, and after an error that ended the command together with that `error`.
import type { AddedPicture } from './media/add-picture.js';
import { UnknownOutcome, codeOf } from './media/requests.js';
import { FilesApiError } from './files/files-http.js';
import type { Tally } from './files/upload.js';

/** How far the work on one file is, for the report when it fails. */
export interface Progress extends Tally {
  /** What a first step already saved in the catalog, when a later step is still to come. */
  changed?: AddedPicture;
}

/** Why something failed, as --json says it. */
export interface Problem {
  problem: string;
  code?: string;
  /** `unknown`: the change may have been saved; `asset request <request>` tells. */
  outcome?: 'unknown';
  request?: string;
}

/** A file that is not done as asked; the others go on. */
export interface FailedFile extends Problem {
  file: string;
  /** The bytes sent before it failed. */
  sent: number;
  changed?: AddedPicture;
}

/** The report of work on several files. */
export interface FileReport<T> {
  added: T[];
  failed?: FailedFile[];
  /** The files after the one whose failure ended the command. */
  notTried?: string[];
}

export function problemOf(problem: string, error: unknown): Problem {
  const code = error instanceof FilesApiError ? error.code : codeOf(error);
  const open = error instanceof UnknownOutcome ? { outcome: 'unknown' as const, request: error.request } : {};
  return { problem, ...(code === null ? {} : { code }), ...open };
}

/** An error that ends the command and whose reason was printed already. */
export class EndedCommand extends Error {
  constructor(readonly problem: Problem) {
    super(problem.problem);
  }
}
