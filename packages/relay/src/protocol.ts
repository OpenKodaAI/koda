/**
 * What the Core and the relay say to each other on `WS /v1/core` (L24 §5.8, §5.8.1). Both ends use
 * this file, so it imports nothing. A text message is a control frame and a binary one belongs to
 * the socket of a device. Neither end trusts the other: a frame that does not read is `null`, and
 * the one who got it closes.
 */
export const RELAY_PROTOCOL = 1;
export const RELAY_LIMITS = {
  /** One Noise transport message. */
  payloadBytes: 65_535,
  headerBytes: 16,
  verifiedStreams: 4,
  unverifiedStreams: 4,
  unverifiedMs: 5_000,
  framesPerSecond: 100,
  pingMs: 25_000,
  idleMs: 60_000,
  rooms: 100,
  ingressPaths: 1_000,
  ingressHeaderBytes: 16_384,
  ingressBodyBytes: 1_048_576,
  /** So that the base64 of a chunk and its fields stay under one frame. */
  ingressChunkBytes: 40_000,
  ingressAnswerMs: 10_000,
  ingressFramesPerSecond: 200,
  ingressPerPathPerSecond: 10,
  ingressPerRoomPerSecond: 30,
  ingressInFlight: 120,
} as const;
/** Close codes of the relay on both of its sockets. The number is all it says (L24 §5.8). */
export const RELAY_CLOSE = {
  done: 1000,
  /** Come back: the relay stops, the Core is away, or nobody proved a key in time. */
  again: 1012,
  /** The other end does not read. */
  slow: 1013,
  /** To a Core: a frame that does not read, or another version. To a device: a text message. */
  refused: 4400,
  /** To a Core only, and only for its key: the relay was not started with this room. */
  room: 4403,
  /** To a Core only: the same room key attached again. */
  replaced: 4409,
  tooMany: 4429,
} as const;
/** A control frame with 1,000 paths is about 67 KB. */
export const CONTROL_BYTES = 131_072;

/** The two families of L18 §5.5: 32 random bytes after the name. */
export const INGRESS_PATH = /^(?:hooks|events)\/[A-Za-z0-9_-]{43}$/;
export const ROOM_ID = /^[A-Za-z0-9_-]{43}$/;
/** What the relay lets through from a vendor. The names are the ones the schemes of L18 read. */
const HEADER_NAME = /^[a-z0-9-]{1,64}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export const STREAM_KINDS = ['open', 'data', 'close'] as const;
export type StreamKind = (typeof STREAM_KINDS)[number];
export interface StreamFrame {
  kind: StreamKind;
  /** Given by the relay. It is never used again while the socket of the Core lives. */
  streamId: number;
  /** The close code of the socket, with `close` only. */
  code?: number;
  payload: Uint8Array;
}

/** The Core → the relay. */
export type CoreControl =
  /** The first message. It proves the room and says what the relay may carry. */
  | { type: 'attach'; v: number; roomKey: string; ingress?: boolean; ingressPaths?: string[] }
  | { type: 'stream-verified'; streamId: number }
  | { type: 'ingress-paths'; ingressPaths: string[] }
  | { type: 'ingress-answer'; ingressId: number; status: number };
/** The relay → the Core. */
export type RelayControl =
  | { type: 'attached'; v: number; roomId: string }
  | {
      type: 'ingress';
      ingressId: number;
      method: 'POST';
      path: string;
      headers: Record<string, string>;
      /** base64. */
      bodyChunk: string;
      last: boolean;
    }
  /** The vendor hung up or its time passed. What came of the request is thrown away. */
  | { type: 'ingress-cancel'; ingressId: number };

/** Version, kind, code (16 bits), stream, length (32 bits each) and four bytes of zero. */
export function encodeStream(frame: StreamFrame): Uint8Array {
  const { payload } = frame;
  if (payload.length > RELAY_LIMITS.payloadBytes) throw new RangeError('payload too large');
  const bytes = new Uint8Array(RELAY_LIMITS.headerBytes + payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, RELAY_PROTOCOL);
  view.setUint8(1, STREAM_KINDS.indexOf(frame.kind));
  view.setUint16(2, frame.code ?? 0);
  view.setUint32(4, frame.streamId);
  view.setUint32(8, payload.length);
  bytes.set(payload, RELAY_LIMITS.headerBytes);
  return bytes;
}

export function decodeStream(bytes: Uint8Array): StreamFrame | null {
  const { headerBytes, payloadBytes } = RELAY_LIMITS;
  if (bytes.length < headerBytes || bytes.length > headerBytes + payloadBytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = STREAM_KINDS[view.getUint8(1)];
  const code = view.getUint16(2);
  const streamId = view.getUint32(4);
  const length = view.getUint32(8);
  if (view.getUint8(0) !== RELAY_PROTOCOL || !kind || streamId === 0) return null;
  if (view.getUint32(12) !== 0 || length !== bytes.length - headerBytes) return null;
  if (kind !== 'data' && length !== 0) return null;
  if (kind !== 'close' && code !== 0) return null;
  const payload = bytes.subarray(headerBytes);
  return { kind, streamId, payload, ...(kind === 'close' ? { code } : {}) };
}

type Fields = Record<string, unknown>;
const isId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffff_ffff;
const only = (value: Fields, names: readonly string[]) =>
  Object.keys(value).every((name) => names.includes(name));

function fields(text: string): Fields | null {
  if (text.length > CONTROL_BYTES) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Fields)
      : null;
  } catch {
    return null;
  }
}

const isPathSet = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= RELAY_LIMITS.ingressPaths &&
  value.every((hash) => typeof hash === 'string' && SHA256_HEX.test(hash));

/** For the relay. */
export function parseCoreControl(text: string): CoreControl | null {
  const frame = fields(text);
  if (!frame) return null;
  switch (frame.type) {
    case 'attach': {
      const { v, roomKey, ingress, ingressPaths } = frame;
      if (!only(frame, ['type', 'v', 'roomKey', 'ingress', 'ingressPaths'])) return null;
      if (typeof v !== 'number' || typeof roomKey !== 'string') return null;
      if (roomKey.length < 43 || roomKey.length > 256) return null;
      if (ingress !== undefined && typeof ingress !== 'boolean') return null;
      if (ingressPaths !== undefined && !isPathSet(ingressPaths)) return null;
      return {
        type: 'attach',
        v,
        roomKey,
        ...(ingress === undefined ? {} : { ingress }),
        ...(ingressPaths === undefined ? {} : { ingressPaths }),
      };
    }
    case 'stream-verified':
      return only(frame, ['type', 'streamId']) && isId(frame.streamId)
        ? { type: 'stream-verified', streamId: frame.streamId }
        : null;
    case 'ingress-paths':
      return only(frame, ['type', 'ingressPaths']) && isPathSet(frame.ingressPaths)
        ? { type: 'ingress-paths', ingressPaths: frame.ingressPaths }
        : null;
    case 'ingress-answer': {
      const { ingressId, status } = frame;
      if (!only(frame, ['type', 'ingressId', 'status']) || !isId(ingressId)) return null;
      return typeof status === 'number' && Number.isInteger(status) && status >= 200 && status < 600
        ? { type: 'ingress-answer', ingressId, status }
        : null;
    }
    default:
      return null;
  }
}

function headerSet(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const headers: Record<string, string> = {};
  let bytes = 0;
  for (const [name, text] of Object.entries(value)) {
    if (!HEADER_NAME.test(name) || typeof text !== 'string') return null;
    bytes += name.length + text.length;
    headers[name] = text;
  }
  return bytes <= RELAY_LIMITS.ingressHeaderBytes ? headers : null;
}

/** For the Core. */
export function parseRelayControl(text: string): RelayControl | null {
  const frame = fields(text);
  if (!frame) return null;
  if (frame.type === 'attached') {
    const { v, roomId } = frame;
    return only(frame, ['type', 'v', 'roomId']) &&
      typeof v === 'number' &&
      typeof roomId === 'string' &&
      ROOM_ID.test(roomId)
      ? { type: 'attached', v, roomId }
      : null;
  }
  if (frame.type === 'ingress-cancel')
    return only(frame, ['type', 'ingressId']) && isId(frame.ingressId)
      ? { type: 'ingress-cancel', ingressId: frame.ingressId }
      : null;
  if (frame.type !== 'ingress') return null;
  const { ingressId, method, path, bodyChunk, last } = frame;
  const headers = headerSet(frame.headers);
  const known = ['type', 'ingressId', 'method', 'path', 'headers', 'bodyChunk', 'last'];
  if (!only(frame, known) || !headers || !isId(ingressId) || method !== 'POST') return null;
  if (typeof path !== 'string' || !INGRESS_PATH.test(path) || typeof last !== 'boolean')
    return null;
  if (typeof bodyChunk !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(bodyChunk)) return null;
  if (bodyChunk.length > Math.ceil(RELAY_LIMITS.ingressChunkBytes / 3) * 4) return null;
  return { type: 'ingress', ingressId, method, path, headers, bodyChunk, last };
}
