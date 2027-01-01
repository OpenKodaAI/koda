import { describe, expect, it } from 'vitest';
import {
  RELAY_CLOSE,
  RELAY_LIMITS,
  decodeStream,
  encodeStream,
  parseCoreControl,
  parseRelayControl,
  type StreamFrame,
} from './protocol';

const key = 'A'.repeat(43);
const hash = 'a'.repeat(64);
const json = (value: unknown) => JSON.stringify(value);

it('L24 §5.8: a WebSocket can close with every code of the relay', () => {
  for (const code of Object.values(RELAY_CLOSE))
    expect([1000, 1012, 1013].includes(code) || (code >= 4400 && code < 4500), `${code}`).toBe(
      true,
    );
  expect(new Set(Object.values(RELAY_CLOSE)).size).toBe(Object.keys(RELAY_CLOSE).length);
});

describe('the frames between the Core and the relay (L24 §5.8)', () => {
  it('carries the bytes of a device in both ways without a change', () => {
    const payload = Uint8Array.from({ length: RELAY_LIMITS.payloadBytes }, (_, i) => i % 251);
    const frames: StreamFrame[] = [
      { kind: 'open', streamId: 1, payload: new Uint8Array() },
      { kind: 'data', streamId: 0xffff_ffff, payload },
      { kind: 'close', streamId: 7, code: 4_401, payload: new Uint8Array() },
    ];
    for (const frame of frames) expect(decodeStream(encodeStream(frame))).toEqual(frame);
    const inside = new Uint8Array(40);
    inside.set(encodeStream(frames[2] as StreamFrame), 8);
    expect(decodeStream(inside.subarray(8, 24))).toEqual(frames[2]);
  });

  it('refuses a payload over one Noise message and every malformed header', () => {
    const payload = new Uint8Array(RELAY_LIMITS.payloadBytes + 1);
    expect(() => encodeStream({ kind: 'data', streamId: 1, payload })).toThrow(RangeError);
    const good = encodeStream({ kind: 'data', streamId: 1, payload: Uint8Array.of(1, 2, 3) });
    const changed = (at: number, value: number) => {
      const bytes = good.slice();
      bytes[at] = value;
      return bytes;
    };
    for (const bytes of [
      new Uint8Array(),
      good.subarray(0, 15),
      good.subarray(0, good.length - 1),
      changed(0, 2),
      changed(1, 3),
      changed(1, 0),
      changed(3, 1),
      changed(7, 0),
      changed(11, 9),
      changed(15, 1),
    ])
      expect(decodeStream(bytes)).toBeNull();
  });

  it('reads what the Core may say and nothing else', () => {
    const attach = { type: 'attach', v: 1, roomKey: key, ingress: true, ingressPaths: [hash] };
    expect(parseCoreControl(json(attach))).toEqual(attach);
    expect(parseCoreControl(json({ type: 'attach', v: 1, roomKey: key }))).toEqual({
      type: 'attach',
      v: 1,
      roomKey: key,
    });
    const answer = { type: 'ingress-answer', ingressId: 3, status: 202 };
    expect(parseCoreControl(json(answer))).toEqual(answer);
    const verified = { type: 'stream-verified', streamId: 9 };
    expect(parseCoreControl(json(verified))).toEqual(verified);
    for (const bad of [
      'null',
      '[]',
      '{',
      json({ type: 'files', files: [] }),
      json({ ...attach, roomKey: 'short' }),
      json({ ...attach, html: '<script>' }),
      json({ ...attach, ingressPaths: ['hooks/x'] }),
      json({ ...attach, ingressPaths: Array.from({ length: 1_001 }, () => hash) }),
      json({ ...answer, status: 99 }),
      json({ ...answer, body: 'x' }),
      json({ ...verified, streamId: 0 }),
      json({ ...verified, streamId: 1.5 }),
    ])
      expect(parseCoreControl(bad), bad.slice(0, 80)).toBeNull();
  });

  it('reads a delivery of the relay only with a path of L18 and bounded fields', () => {
    const delivery = {
      type: 'ingress',
      ingressId: 5,
      method: 'POST',
      path: `hooks/${key}`,
      headers: { 'content-type': 'application/json' },
      bodyChunk: 'e30=',
      last: true,
    };
    expect(parseRelayControl(json(delivery))).toEqual(delivery);
    for (const patch of [
      { method: 'GET' },
      { path: `hooks/${key}?x=1` },
      { path: `rpc/${key}` },
      { path: `../hooks/${key}` },
      { headers: { 'X-Upper': 'a' } },
      { headers: { a: 1 } },
      { headers: { a: 'b'.repeat(RELAY_LIMITS.ingressHeaderBytes) } },
      { bodyChunk: '***' },
      { bodyChunk: 'A'.repeat(60_000) },
      { last: 'yes' },
      { extra: true },
    ])
      expect(
        parseRelayControl(json({ ...delivery, ...patch })),
        json(patch).slice(0, 60),
      ).toBeNull();
    expect(parseRelayControl(json({ type: 'attached', v: 1, roomId: key }))).not.toBeNull();
    expect(parseRelayControl(json({ type: 'attached', v: 1, roomId: '../x' }))).toBeNull();
  });

  it('keeps the largest delivery frame under the size of one frame', () => {
    const chunk = Buffer.alloc(RELAY_LIMITS.ingressChunkBytes, 7).toString('base64');
    expect(chunk.length + 512).toBeLessThan(RELAY_LIMITS.payloadBytes);
  });
});
