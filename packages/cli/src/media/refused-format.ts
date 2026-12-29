// A file that the media catalog refused as one of its format, and may take as one that is only downloaded. Nothing is
// ever turned into a download by itself: the command line has to say so.
import { DATA_KINDS } from '../files/data-kinds.js';
import { FilesApiError } from '../files/files-http.js';
import { CoreFailure } from '../remote/core-failure.js';
import { type ItemFormat, isDownload, kindOf, nounsOf } from './item-kinds.js';

/** The refusals that say something against a file as one of its format, and nothing against it as a download. */
const ABOUT_FORMAT: ReadonlySet<string> = new Set([
  'FILE_FORMAT_UNKNOWN',
  'FILE_KIND_NOT_ALLOWED',
  'CONTENT_DATA_INVALID',
  'CONTENT_DATA_TOO_LARGE',
  'FILE_ORIGINAL_ANIMATED',
  'MEDIA_KIND_UNSUPPORTED',
]);

const refusalCode = (error: unknown): string | null => {
  if (error instanceof FilesApiError) return error.code;
  return error instanceof CoreFailure ? error.coreError.code : null;
};

/** Whether the refused file can be kept as a download; one that was sent as a download already cannot. */
export const hasWayOut = (error: unknown, format: ItemFormat): error is Error =>
  !isDownload(format) && ABOUT_FORMAT.has(refusalCode(error) ?? '');

/** What a server says of a format it does not know. */
const UNKNOWN_FORMAT: ReadonlySet<string | null> = new Set(['FILE_FORMAT_UNKNOWN', 'MEDIA_KIND_UNSUPPORTED']);

/**
 * That the server is older than the kind of the file, when that is why it refused it with `code`: it does not know the
 * format of a data kind that this command knows. Null for any other refusal.
 */
export function olderThanKind(origin: string, format: Pick<ItemFormat, 'ext'>, code: string | null): string | null {
  const kind = kindOf(format);
  if (!UNKNOWN_FORMAT.has(code) || !DATA_KINDS.some(({ id }) => id === kind)) return null;
  return tooOldFor(origin, kind);
}

export const tooOldFor = (origin: string, kind: string): string =>
  `${origin} does not know ${nounsOf(kind)}: its Foliwake engine is older than this command. Update the server.`;

/** The refusal, `cause`, with what the command line can say instead. */
export class RefusedFormat extends Error {
  readonly advice: string;

  /** `isVersion`: the name is of an item already, whose versions are all of one kind. */
  constructor(
    override readonly cause: Error,
    name: string,
    isVersion: boolean,
    readonly format: ItemFormat,
  ) {
    super(cause.message, { cause });
    const flags = `--as ${isVersion ? '<another name>' : name} --as-file`;
    this.advice = `To keep the file as it is, unchecked and only to be downloaded, add it with ${flags}.`;
  }
}

/** What the server advises a client of its API; the command line says the same with its own words. */
const API_ADVICE = / ?To keep the file as it is, only to be downloaded, upload it with the extension "fwdl" .*$/;

export const withoutApiAdvice = (line: string): string => line.replace(API_ADVICE, '');
