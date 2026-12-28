// What of a video is worth a word before it is sent, although it is taken: its index stands after the pictures, so
// that it starts late, or its pictures are not H.264, which some browsers do not play. Neither is ever a refusal. Only
// the headers of a few boxes are read, with the engine's reader of them (files/mp4/).
import { isPrintable } from '../lib/plain-text.js';
import { shellWord } from '../lib/shell-word.js';
import { type ByteSource, HeldFile } from './held-file.js';
import { requireSound } from './local-check.js';
import { boxHeaderAt } from './mp4/iso-boxes.js';

/** A place in the file, from `start` up to `end`. */
interface Span {
  start: number;
  end: number;
}

interface Box extends Span {
  type: string;
  inside: Span;
}

const HEADER_BYTES = 16;

/** The boxes of a span one after another, up to one that is damaged. */
async function* boxesIn(source: ByteSource, { start, end }: Span): AsyncGenerator<Box> {
  for (let at = start; at < end;) {
    const bytes = new Uint8Array(Math.min(HEADER_BYTES, end - at));
    await source.readInto(at, bytes);
    const header = boxHeaderAt(bytes, 0, end - at);
    if (header === null) return;
    const next = at + header.size;
    yield { type: header.type, start: at, end: next, inside: { start: at + header.headerBytes, end: next } };
    at = next;
  }
}

/** The first box at the end of a path of types, each directly inside the one before. */
async function boxAt(source: ByteSource, span: Span, [type, ...deeper]: readonly string[]): Promise<Box | null> {
  for await (const box of boxesIn(source, span)) {
    if (box.type !== type) continue;
    return deeper.length === 0 ? box : boxAt(source, box.inside, deeper);
  }
  return null;
}

/** Of a handler box: version and flags, a reserved field, then the type of the track. */
const HANDLER_TYPE_AT = 8;

async function isVideoTrack(source: ByteSource, track: Box): Promise<boolean> {
  const handler = await boxAt(source, track.inside, ['mdia', 'hdlr']);
  if (handler === null) return false;
  const type = new Uint8Array(4);
  await source.readInto(handler.inside.start + HANDLER_TYPE_AT, type);
  return Buffer.from(type).toString('latin1') === 'vide';
}

/** Of the box that describes the samples: version and flags, and their count, before the first description. */
const DESCRIPTIONS_AT = 8;

/** The codec of the first video track as the file names it, such as `avc1`; null when it does not say. */
async function codecOf(source: ByteSource, index: Box): Promise<string | null> {
  for await (const track of boxesIn(source, index.inside)) {
    if (track.type !== 'trak' || !(await isVideoTrack(source, track))) continue;
    const table = await boxAt(source, track.inside, ['mdia', 'minf', 'stbl', 'stsd']);
    if (table === null) return null;
    const { start, end } = table.inside;
    const first = await boxesIn(source, { start: start + DESCRIPTIONS_AT, end }).next();
    return first.value?.type ?? null;
  }
  return null;
}

export interface VideoTraits {
  /** The index (`moov`) stands after the pictures: a player has to fetch the end of the file first. */
  isIndexLast: boolean;
  codec: string | null;
}

/** What the boxes of a video say of how it plays; the file has passed its check. */
export async function videoTraits(source: ByteSource): Promise<VideoTraits> {
  const whole = { start: 0, end: source.size };
  const [index, data] = [await boxAt(source, whole, ['moov']), await boxAt(source, whole, ['mdat'])];
  if (index === null) return { isIndexLast: false, codec: null };
  return { isIndexLast: data !== null && data.start < index.start, codec: await codecOf(source, index) };
}

/** The names of H.264 in a file. */
const H264: ReadonlySet<string> = new Set(['avc1', 'avc3']);

/** The command that moves the index to the start and changes nothing else; null when it cannot be copied as it is. */
function fastStartCommand(file: string): string | null {
  const place = file.startsWith('-') ? `./${file}` : file;
  const result = `${place.replace(/\.mp4$/i, '')}.faststart.mp4`;
  const command = `ffmpeg -i ${shellWord(place)} -c copy -movflags +faststart ${shellWord(result)}`;
  return isPrintable(command) ? command : null;
}

function indexNote(file: string): string {
  const command = fastStartCommand(file);
  const way = command === null ? 'ffmpeg with -c copy -movflags +faststart' : `\`${command}\``;
  const late = `${file}: its index (moov) stands after the pictures, so it starts late.`;
  return `${late} ${way} makes a copy that starts at once.`;
}

const codecNote = (file: string, codec: string): string =>
  `${file}: its pictures are not H.264 but ${JSON.stringify(codec)}, which some browsers do not play. Export it with ` +
  'H.264 pictures to have it play everywhere.';

/** What to say of the video `file` before it is sent; nothing of one that is broken, which is refused later. */
export async function videoNotes(file: string): Promise<string[]> {
  const held = await HeldFile.at(file);
  const isSound = await requireSound({ held, ext: 'mp4' }).then(
    () => true,
    () => false,
  );
  if (!isSound) return [];
  const { isIndexLast, codec } = await held.look(videoTraits);
  return [
    ...(isIndexLast ? [indexNote(file)] : []),
    ...(codec === null || H264.has(codec) ? [] : [codecNote(file, codec)]),
  ];
}
