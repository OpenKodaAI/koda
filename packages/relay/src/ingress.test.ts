import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Delivery, Reply } from './delivery';
import { RELAY_LIMITS, parseRelayControl } from './protocol';
import { KEY, ROOM, rig } from './testing';

const TOKEN = 't'.repeat(43);
const PATH = `hooks/${TOKEN}`;
const pathAt = (at: number) => `hooks/${String(at).padStart(43, 'a')}`;
const request = { path: PATH, headers: {}, length: 0 };
const sha = (path: string) => createHash('sha256').update(path).digest('hex');

function start(paths: string[] = [PATH], options: { slow?: boolean } = {}) {
  const r = rig();
  const core = r.core({ ingress: true, ingressPaths: paths.map(sha) }, options);
  function post(path = PATH, body: Uint8Array[] = [], headers: Record<string, string> = {}) {
    const state = { reply: undefined as Reply | undefined, more: 0, silent: false, wait: false };
    const result = r.rooms.deliver(
      ROOM,
      { path, headers, length: 0 },
      {
        reply: (reply) => (state.reply = reply),
        more: () => (state.more += 1),
      },
    );
    if (!result) state.silent = true;
    else if ('status' in result) state.reply = result;
    else {
      for (const part of body) state.wait = !result.push(part);
      return Object.assign(state, { delivery: result as Delivery });
    }
    return Object.assign(state, { delivery: undefined });
  }
  const send = (path = PATH, body: Uint8Array[] = []) => {
    const posted = post(path, body);
    posted.delivery?.end();
    return posted;
  };
  const frames = () =>
    core.controls.flatMap((frame) => {
      const parsed = parseRelayControl(JSON.stringify(frame));
      return parsed?.type === 'ingress' ? [parsed] : [];
    });
  return { ...r, core, post, send, frames };
}

describe('L24 §5.8.1', () => {
  it('L24 AC 33: carries an announced path and refuses the others without a trace', () => {
    const { core, send, frames, rooms } = start([]);
    for (let turn = 0; turn < 100; turn += 1) expect(send().reply).toEqual({ status: 404 });
    expect(frames()).toEqual([]);
    core.say({ type: 'ingress-paths', ingressPaths: [sha(PATH)] });
    const posted = send(PATH, [Buffer.from('hello')]);
    expect(frames()).toEqual([
      {
        type: 'ingress',
        ingressId: 1,
        method: 'POST',
        path: PATH,
        headers: {},
        bodyChunk: Buffer.from('hello').toString('base64'),
        last: true,
      },
    ]);
    expect(posted.reply).toBeUndefined();
    core.say({ type: 'ingress-answer', ingressId: 1, status: 202 });
    expect(posted.reply).toEqual({ status: 202 });
    core.say({ type: 'ingress-answer', ingressId: 1, status: 500 });
    expect(posted.reply).toEqual({ status: 202 });
    core.say({ type: 'ingress-paths', ingressPaths: [] });
    expect(send().reply).toEqual({ status: 404 });
    expect(rooms.deliver('x'.repeat(43), request, { reply() {}, more() {} })).toEqual({
      status: 404,
    });
  });

  it('L24 AC 32: nothing without the wish of the Core, also after it takes the wish back', () => {
    const { rooms, core } = rig();
    const none = { reply() {}, more() {} };
    const desktop = core({ ingressPaths: [sha(PATH)] });
    expect(rooms.deliver(ROOM, request, none)).toEqual({ status: 404 });
    desktop.say({ type: 'ingress-paths', ingressPaths: [sha(PATH)] });
    expect(rooms.deliver(ROOM, request, none)).toEqual({ status: 404 });
    desktop.say({
      type: 'attach',
      v: 1,
      roomKey: KEY,
      ingress: true,
      ingressPaths: [sha(PATH)],
    });
    expect(rooms.deliver(ROOM, request, none)).toHaveProperty('push');
    desktop.say({ type: 'attach', v: 1, roomKey: KEY });
    expect(rooms.deliver(ROOM, request, none)).toEqual({ status: 404 });
  });

  it('L24 AC 33: the eleventh request to a path and the 31st of a room wait for a slot', () => {
    const { send, clock } = start([0, 1, 2, 3].map(pathAt));
    const burst = (path: string, count: number) =>
      Array.from({ length: count }, () => send(path).reply);
    expect(burst(pathAt(0), 11)).toEqual([
      ...Array<undefined>(10).fill(undefined),
      { status: 429, retryAfter: 1 },
    ]);
    burst(pathAt(1), 10);
    expect(burst(pathAt(2), 10).filter(Boolean)).toEqual([]);
    expect(send(pathAt(3)).reply).toEqual({ status: 429, retryAfter: 1 });
    clock.pass(999);
    expect(send(pathAt(3)).reply?.status).toBe(429);
    clock.pass(1);
    expect(send(pathAt(3)).reply).toBeUndefined();
  });

  it('has 120 requests under way at most', () => {
    const paths = Array.from({ length: 13 }, (_, at) => pathAt(at));
    const { send, clock, core } = start(paths);
    for (let at = 0; at < 120; at += 1) {
      if (at % 30 === 0) clock.pass(1_000);
      expect(send(paths[at % 13]).reply, String(at)).toBeUndefined();
    }
    clock.pass(1_000);
    expect(send(paths[0]).reply).toEqual({ status: 429, retryAfter: 1 });
    core.say({ type: 'ingress-answer', ingressId: 1, status: 200 });
    expect(send(paths[0]).reply).toBeUndefined();
  });

  it('L24 AC 38: 30 answers in a second while the Core is away, then none', () => {
    const { rooms, clock } = rig();
    const ask = () => rooms.deliver(ROOM, request, { reply() {}, more() {} });
    for (let at = 0; at < 30; at += 1) expect(ask()).toEqual({ status: 503, retryAfter: 60 });
    expect(ask()).toBeUndefined();
    clock.pass(1_000);
    expect(ask()).toEqual({ status: 503, retryAfter: 60 });
  });

  it('splits a body, keeps its order and stops at one byte over 1 MiB', () => {
    const { post, frames, core, clock } = start();
    const body = Buffer.alloc(RELAY_LIMITS.ingressBodyBytes, 0).map((_, at) => at % 251);
    const whole = post(PATH, [body.subarray(0, 100), body.subarray(100)], { 'x-id': '"é"' });
    whole.delivery?.end();
    expect(whole.reply).toBeUndefined();
    const got = frames();
    expect(Buffer.concat(got.map((one) => Buffer.from(one.bodyChunk, 'base64')))).toEqual(
      Buffer.from(body),
    );
    expect(got.map(({ last }) => last)).toEqual([...got.slice(1).map(() => false), true]);
    expect(got[0]?.headers).toEqual({ 'x-id': '"é"' });
    expect(got.slice(1).every(({ headers }) => Object.keys(headers).length === 0)).toBe(true);

    clock.pass(1_000);
    const more = post(PATH, [body, Buffer.alloc(1)]);
    expect(more.reply).toEqual({ status: 413 });
    expect(core.controls.at(-1)).toEqual({ type: 'ingress-cancel', ingressId: 2 });
  });

  it('refuses what is too large before it counts, and only of an announced path', () => {
    const { rooms, send } = start();
    const none = { reply() {}, more() {} };
    const large = { ...request, length: RELAY_LIMITS.ingressBodyBytes + 1 };
    for (let at = 0; at < 20; at += 1) {
      expect(rooms.deliver(ROOM, large, none)).toEqual({ status: 413 });
      expect(rooms.deliver(ROOM, { ...request, headers: null }, none)).toEqual({ status: 431 });
      expect(rooms.deliver(ROOM, { ...large, path: pathAt(1) }, none)).toEqual({ status: 404 });
    }
    expect(send().reply).toBeUndefined();
  });

  it('keeps a frame with the largest headers under the size of a frame', () => {
    const { post, core } = start();
    const headers = { 'x-a': '"'.repeat(RELAY_LIMITS.ingressHeaderBytes - 3) };
    post(PATH, [Buffer.alloc(200_000, 1)], headers).delivery?.end();
    const texts = core.got.filter((one) => typeof one === 'string' && one.includes('"ingress"'));
    expect(texts.length).toBeGreaterThan(5);
    for (const text of texts)
      expect(Buffer.byteLength(String(text))).toBeLessThanOrEqual(RELAY_LIMITS.payloadBytes);
  });

  it('answers 504 after ten seconds, drops the rest and tells the Core', () => {
    const { send, core, clock, frames } = start([PATH], { slow: true });
    const posted = send(PATH, [Buffer.alloc(200_000, 1)]);
    core.flush(1);
    clock.pass(9_999);
    expect(posted.reply).toBeUndefined();
    clock.pass(1);
    expect(posted.reply).toEqual({ status: 504 });
    core.flush();
    expect(frames().length).toBeLessThan(3);
    expect(core.controls.at(-1)).toEqual({ type: 'ingress-cancel', ingressId: 1 });
  });

  it('a request that the Core never heard of needs no word to it', () => {
    const { send, device, core, clock } = start([PATH], { slow: true });
    device();
    const posted = send(PATH, [Buffer.alloc(10)]);
    clock.pass(10_000);
    expect(posted.reply).toEqual({ status: 504 });
    core.flush();
    expect(core.controls).toHaveLength(1);
  });

  it('tells the Core when the vendor hangs up, and the vendor when the Core leaves', () => {
    const { post, core } = start();
    const first = post(PATH, [Buffer.alloc(100_000)]);
    first.delivery?.gone();
    expect(first.reply).toBeUndefined();
    expect(core.controls.at(-1)).toEqual({ type: 'ingress-cancel', ingressId: 1 });
    const second = post();
    core.events.closed();
    expect(second.reply).toEqual({ status: 503, retryAfter: 60 });
  });

  it('asks the vendor to wait instead of keeping its body', () => {
    const { post, core } = start([PATH], { slow: true });
    const first = post(PATH, [Buffer.alloc(150_000)]);
    // One frame is on the socket. 110,000 bytes wait here.
    expect(first).toMatchObject({ wait: true, more: 0 });
    core.flush(1);
    expect(first.more).toBe(1);
  });

  it('sends 200 frames in a second and goes on with the next', () => {
    const paths = [0, 1, 2].map(pathAt);
    const { send, frames, clock } = start(paths);
    for (let at = 0; at < 9; at += 1)
      send(paths[at % 3], [Buffer.alloc(RELAY_LIMITS.ingressBodyBytes)]);
    expect(frames()).toHaveLength(200);
    clock.pass(999);
    expect(frames()).toHaveLength(200);
    clock.pass(1);
    expect(frames().filter(({ last }) => last)).toHaveLength(9);
  });

  it('L24 AC 33: a device waits for one frame of a flood at most', () => {
    const paths = [0, 1, 2].map(pathAt);
    const { send, device, core, frames } = start(paths, { slow: true });
    const phone = device();
    core.verify(1);
    core.flush();
    for (let at = 0; at < 30; at += 1)
      send(paths[at % 3], [Buffer.alloc(RELAY_LIMITS.ingressBodyBytes)]);
    for (let turn = 1; turn <= 20; turn += 1) {
      phone.say(new Uint8Array([turn]));
      phone.say(new Uint8Array([turn]));
      const before = frames().length;
      core.flush(3);
      expect(core.streams.at(-1)?.payload).toEqual(new Uint8Array([turn]));
      expect(frames().length - before).toBe(1);
    }
  });
});
