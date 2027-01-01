import type { HostCalls } from '../link/ports';

type Answer = Awaited<ReturnType<HostCalls['hostlink']['computer']['screencast']>>;
type Frame = Answer extends AsyncIterable<infer F> ? F : never;
type Item = Extract<Frame, { type: 'items' }>['items'][number];
export type Piece = Extract<Item, { final: boolean }>;

export interface Picture {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

/** What `computer.takeover.view` may carry as base64. */
export const MAX_PICTURE_BYTES = 3 * 1_048_576;

const isJpeg = (bytes: Uint8Array) =>
  bytes.length > 4 &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes[2] === 0xff &&
  bytes.at(-2) === 0xff &&
  bytes.at(-1) === 0xd9;

/**
 * Puts the pieces of a picture of a host together (L24b §3.2). Returns the picture with its last
 * piece. `refused`: a host that sends anything but whole pictures of a page gets no viewer.
 */
export function pictureJoiner() {
  let open: { seq: number; pieces: Uint8Array[]; size: number } | undefined;
  let last = -1;

  return (piece: Piece): Picture | 'refused' | undefined => {
    const { jpeg, final, width, height, seq } = piece;
    if (open ? open.seq !== seq : seq <= last) return 'refused';
    open ??= { seq, pieces: [], size: 0 };
    open.pieces.push(jpeg);
    open.size += jpeg.byteLength;
    if (jpeg.byteLength === 0 || open.size > MAX_PICTURE_BYTES) return 'refused';
    if (!final) return undefined;
    const whole = Buffer.concat(open.pieces, open.size);
    open = undefined;
    last = seq;
    return isJpeg(whole) ? { jpeg: whole, width, height } : 'refused';
  };
}
