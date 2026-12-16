// create-foliwake: reads the tar archive GitHub makes of a repository (`git archive`: ustar, with pax headers for the
// commit and for long paths). In memory, and only to look: nothing is written, and no path is judged here
// (demo-files.ts does that). What such an archive never has (another entry type, a size in another form) is refused,
// not guessed.
const BLOCK = 512;
const CHECKSUM = { start: 148, end: 156 };
/** Far more than the showroom has; an archive of nothing but names costs time, whatever its size. */
const MAX_ENTRIES = 20_000;
const MAX_PAX_BYTES = 64 * 1024;
const COMMIT = /^[0-9a-f]{40,64}$/;

export interface TarEntry {
  /** As written in the archive */
  path: string;
  kind: 'file' | 'folder' | 'link';
  bytes: Buffer;
}

export interface TarArchive {
  /** The commit the archive was made from, when it says so */
  commit: string | null;
  entries: TarEntry[];
}

export class TarError extends Error {}

const KINDS: Readonly<Record<string, TarEntry['kind']>> = {
  '0': 'file',
  '\0': 'file',
  '1': 'link',
  '2': 'link',
  '5': 'folder',
};

function textOf(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.toString('utf8', 0, end === -1 ? length : end);
}

function numberOf(header: Buffer, start: number, length: number): number {
  const digits = textOf(header, start, length).trim();
  if (!/^[0-7]+$/.test(digits)) throw new TarError('a header has no octal number where one belongs');
  return Number.parseInt(digits, 8);
}

/** The sum of the header's bytes, its own field read as spaces. */
function checksumOf(header: Buffer): number {
  let sum = 0;
  header.forEach((byte, at) => {
    sum += at >= CHECKSUM.start && at < CHECKSUM.end ? 0x20 : byte;
  });
  return sum;
}

function ustarPath(header: Buffer): string {
  const name = textOf(header, 0, 100);
  const prefix = textOf(header, 345, 155);
  return prefix ? `${prefix}/${name}` : name;
}

/** The records of a pax header: `<length> <key>=<value>\n`, the length counting the whole record in bytes. */
function paxRecords(bytes: Buffer): Map<string, string> {
  if (bytes.length > MAX_PAX_BYTES) throw new TarError('a pax header is too large');
  const records = new Map<string, string>();
  for (let at = 0; at < bytes.length; ) {
    const space = bytes.indexOf(0x20, at);
    const length = Number(bytes.toString('latin1', at, space));
    const record = bytes.toString('utf8', space + 1, at + length);
    const equals = record.indexOf('=');
    const isWhole = Number.isInteger(length) && length > 0 && at + length <= bytes.length;
    if (!isWhole || equals < 1 || !record.endsWith('\n')) throw new TarError('a pax header is damaged');
    records.set(record.slice(0, equals), record.slice(equals + 1, -1));
    at += length;
  }
  return records;
}

/** Every entry of an unpacked tar archive, in its order. Throws TarError when it is damaged or cut off. */
export function readTar(tar: Buffer): TarArchive {
  const entries: TarEntry[] = [];
  let commit: string | null = null;
  let longPath: string | undefined;
  let at = 0;
  for (let count = 0; ; count++) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.length < BLOCK) throw new TarError('it ends too early');
    if (header.every((byte) => byte === 0)) return { commit, entries };
    if (count === MAX_ENTRIES) throw new TarError(`it has more than ${MAX_ENTRIES} entries`);
    if (checksumOf(header) !== numberOf(header, CHECKSUM.start, 8)) throw new TarError('a header is damaged');
    const size = numberOf(header, 124, 12);
    const bytes = tar.subarray(at + BLOCK, at + BLOCK + size);
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;

    const type = String.fromCharCode(header[156]);
    if (type === 'g') {
      const comment = paxRecords(bytes).get('comment') ?? '';
      if (COMMIT.test(comment)) commit = comment;
      continue;
    }
    if (type === 'x') {
      const records = paxRecords(bytes);
      if (records.has('size')) throw new TarError('an entry gives its size in a form that is not supported');
      longPath = records.get('path');
      continue;
    }
    const kind = KINDS[type];
    if (!kind) throw new TarError(`an entry has the unsupported type "${type}"`);
    entries.push({ path: longPath ?? ustarPath(header), kind, bytes });
    longPath = undefined;
  }
}
