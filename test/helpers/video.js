// MP4 files for tests, made of a few boxes: enough for a check, and nothing to play.
const uint32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

/** A box; `size`: what its header says of its length instead of the truth. */
export function box(type, payload = [], { size } = {}) {
  const inside = Buffer.concat([payload].flat().map((part) => Buffer.from(part)));
  return Buffer.concat([uint32(size ?? inside.length + 8), Buffer.from(type, 'latin1'), inside]);
}

/** The header of a box whose length, header included, is told in 64 bits; the rest of the box is up to the caller. */
export function longHeader(type, bytes) {
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(bytes));
  return Buffer.concat([uint32(1), Buffer.from(type, 'latin1'), length]);
}

export const ftyp = () => box('ftyp', ['isom', uint32(512), 'iso2avc1mp41']);

const handlerOf = (type) => box('hdlr', [Buffer.alloc(8), type, Buffer.alloc(12)]);

const samplesOf = (codec) => box('stbl', [box('stsd', [uint32(0), uint32(1), box(codec, Buffer.alloc(78))])]);

/** A track: `vide` with its codec, or `soun`. */
export const track = (codec = 'avc1', handler = 'vide') =>
  box('trak', [
    box('tkhd', Buffer.alloc(12)),
    box('mdia', [box('mdhd', Buffer.alloc(8)), handlerOf(handler), box('minf', [samplesOf(codec)])]),
  ]);

/** The index. */
export const moov = (...tracks) => box('moov', [box('mvhd', Buffer.alloc(20)), ...tracks]);

/** A video as browsers like it: the index first, its pictures H.264. `mark` gives it bytes of its own. */
export const goodVideo = (mark = '') => Buffer.concat([ftyp(), moov(track()), box('mdat', [mark])]);

/** The same with its index at the end. */
export const lateVideo = (mark = '') => Buffer.concat([ftyp(), box('mdat', [mark]), moov(track())]);

/** A file that was cut off in the middle of its pictures. */
export const cutVideo = () => goodVideo('the pictures').subarray(0, -4);
