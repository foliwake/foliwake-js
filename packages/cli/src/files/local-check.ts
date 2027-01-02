// What this computer checks of a file before it sends a byte. Of a video it looks at a few places, so that a broken one
// of 2 GiB is refused at once; an SVG picture, which has at most 5 MB, is read whole. Both checks are the engine's own
// (files/mp4/, copied by tools/video-check-sync.mjs, and files/svg-check/, by tools/svg-check-sync.mjs), and a refusal
// here has the code and the words of the server's. The server checks every file again, and those of all other formats
// alone.
import { FilesApiError } from './files-http.js';
import type { ByteSource, HeldFile } from './held-file.js';
import { FTYP_MAX_BYTES, NotAVideo, checkBoxes, checkFileType } from './mp4/mp4-boxes.js';

/** What the engine advises for a refused video (its src/files/video.ts, foliwake/foliwake). Keep it in step. */
const VIDEO_FIX = 'Export the video as MP4 again; the file is cut off, damaged or another format renamed to .mp4.';

/** Throws the refusal of a video whose boxes are not as the engine wants them. */
export async function checkVideo(source: ByteSource): Promise<void> {
  const head = new Uint8Array(Math.min(FTYP_MAX_BYTES, source.size));
  await source.readInto(0, head);
  try {
    checkFileType(head, source.size);
    await checkBoxes(source);
  } catch (error) {
    if (!(error instanceof NotAVideo)) throw error;
    throw new FilesApiError(422, 'CONTENT_DATA_INVALID', `The file ${error.message}. ${VIDEO_FIX}`);
  }
}

/** What the engine advises for a refused SVG (its src/files/svg/format.ts, foliwake/foliwake). Keep it in step. */
const SVG_FIX = 'Export it as plain SVG, without scripts, animations and addresses of other files, or as PNG.';

/** Throws the refusal of an SVG that the engine does not take as a picture. The parser is loaded with the first one. */
async function checkSvg(source: ByteSource): Promise<void> {
  const { readSvg, svgSizeProblem } = await import('./svg-check/svg/read-svg.js');
  const { SvgRefusal } = await import('./svg-check/svg/refusal.js');
  try {
    const tooLarge = svgSizeProblem(source.size);
    if (tooLarge !== null) throw new SvgRefusal(tooLarge, null, 'too-large');
    const bytes = Buffer.alloc(source.size);
    await source.readInto(0, bytes);
    readSvg(bytes);
  } catch (error) {
    if (!(error instanceof SvgRefusal)) throw error;
    const code = error.kind === 'too-large' ? 'CONTENT_DATA_TOO_LARGE' : 'CONTENT_DATA_INVALID';
    const why = error.message.replace(/\.$/, '');
    throw new FilesApiError(422, code, `The file cannot be a picture: ${why}. ${SVG_FIX}`);
  }
}

/** The checks by the extension a file is stored with. */
const CHECKS: Readonly<Record<string, (source: ByteSource) => Promise<void>>> = {
  mp4: checkVideo,
  svg: checkSvg,
};

/** The same of bytes that are sent as they are. */
export async function requireSoundBytes(bytes: Uint8Array, ext: string): Promise<void> {
  const readInto = async (offset: number, target: Uint8Array) => {
    target.set(bytes.subarray(offset, offset + target.byteLength));
  };
  if (isCheckedHere(ext)) await CHECKS[ext]!({ size: bytes.byteLength, readInto });
}

export const isCheckedHere = (ext: string): boolean => Object.hasOwn(CHECKS, ext);

/** Throws the refusal of a file that the server would refuse too, as far as it can be known here. */
export async function requireSound({ held, ext }: { held: HeldFile; ext: string }): Promise<void> {
  if (isCheckedHere(ext)) await held.look(CHECKS[ext]!);
}

/** The same refusal answered, for a command that tells of several files together; null: none is known here. */
export async function refusalOf(file: { held: HeldFile; ext: string }): Promise<FilesApiError | null> {
  try {
    await requireSound(file);
    return null;
  } catch (error) {
    if (error instanceof FilesApiError) return error;
    throw error;
  }
}
