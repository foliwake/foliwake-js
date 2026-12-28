// What this computer checks of a file before it sends a byte: the formats whose check looks at a few places of the
// file, so that a broken one of 2 GiB is refused at once. The check is the engine's own (files/mp4/, copied by
// tools/video-check-sync.mjs), and its refusal here has the code and the words of the server's. The server checks
// every file again, and those of all other formats alone.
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

/** The checks by the extension a file is stored with. */
const CHECKS: Readonly<Record<string, (source: ByteSource) => Promise<void>>> = { mp4: checkVideo };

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
