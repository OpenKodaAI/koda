import { it } from 'vitest';
import {
  decodeStream,
  encodeStream,
  parseCoreControl,
  parseRelayControl,
  RELAY_LIMITS,
  STREAM_KINDS,
} from 'koda-relay/protocol';
import { Initiator, keyPairFrom, NoiseError, Responder, type Transport } from '@koda/noise';
import { FakeClock } from '../../src/core/kernel';
import { greet, prologueOf } from '../../src/core/remote/greeting';
import type { RemoteLink } from '../../src/core/remote/ports';
import { createIngress, PENDING_BYTES } from '../../src/core/remote/relay/ingress';
import { choices, damaged, expect, fc, holds, pieces, taker } from './support';

/** The frames of the relay and the handshake of a phone (L24 §4.4, §5.5, §5.8). */

/** Few of the texts are a frame, so there are more of them. */
const RUNS_OF_FRAMES = 5_000;

const secret = fc.uint8Array({ minLength: 32, maxLength: 32 });
const json = fc.jsonValue({ maxDepth: 2 });

it('relay: a frame of a stream comes back, and any other bytes are no frame', async () => {
  const frame = fc.record({
    kind: fc.constantFrom(...STREAM_KINDS),
    streamId: fc.integer({ min: 1, max: 0xffff_ffff }),
    payload: fc.uint8Array({ maxLength: 60 }),
    code: fc.integer({ min: 0, max: 0xffff }),
  });
  await holds(
    fc.property(frame, ({ kind, streamId, payload, code }) => {
      const whole = {
        ...{ kind, streamId, payload: kind === 'data' ? payload : new Uint8Array() },
        ...(kind === 'close' ? { code } : {}),
      };
      expect(decodeStream(encodeStream(whole))).toEqual(whole);
    }),
  );
  /** Bytes with a header that is right in most of its fields. */
  const near = fc
    .record({
      ...{
        version: fc.constantFrom(1, 1, 1, 0, 2),
        kind: fc.nat(3),
        code: fc.constantFrom(0, 0, 1_000),
      },
      ...{ streamId: fc.constantFrom(1, 1, 0, 0xffff_ffff), zero: fc.constantFrom(0, 0, 0, 1) },
      ...{ payload: fc.uint8Array({ maxLength: 3 }), more: fc.constantFrom(0, 0, 1) },
    })
    .map(({ version, kind, code, streamId, zero, payload, more }) => {
      const head = Buffer.alloc(16);
      head.set([version, kind]);
      head.writeUInt16BE(code, 2);
      head.writeUInt32BE(streamId, 4);
      head.writeUInt32BE(payload.length + more, 8);
      head.writeUInt32BE(zero, 12);
      return Uint8Array.from([...head, ...payload]);
    });
  await holds(
    fc.property(fc.oneof(near, fc.uint8Array({ maxLength: 40 })), (bytes) => {
      const read = decodeStream(bytes);
      if (!read) return;
      expect(encodeStream(read)).toEqual(bytes);
      if (read.kind !== 'data') expect(read.payload).toHaveLength(0);
      if (read.kind !== 'close') expect(bytes[2]).toBe(0);
      expect(read.streamId).toBeGreaterThan(0);
    }),
    RUNS_OF_FRAMES,
  );
  const most = RELAY_LIMITS.headerBytes + RELAY_LIMITS.payloadBytes;
  const large = encodeStream({
    ...{ kind: 'data', streamId: 1 },
    payload: new Uint8Array(RELAY_LIMITS.payloadBytes),
  });
  expect(large).toHaveLength(most);
  expect(decodeStream(large)).not.toBeNull();
  expect(decodeStream(Uint8Array.from([...large, 0]))).toBeNull();
});

it('relay: a control frame is one of the known ones with known fields, or none', async () => {
  const types = [
    'attach',
    'attached',
    'stream-verified',
    'ingress',
    'ingress-cancel',
    'ingress-paths',
  ];
  const known = fc.record(
    {
      type: fc.constantFrom(...types, 'ingress-answer'),
      ...{
        v: fc.oneof(fc.constant(1), json),
        roomKey: fc.oneof(fc.constant('k'.repeat(43)), json),
      },
      ...{ roomId: fc.oneof(fc.constant('r'.repeat(43)), json), ingress: json, headers: json },
      ...{ streamId: fc.oneof(fc.nat(), json), ingressId: fc.oneof(fc.nat(), json) },
      ...{ status: fc.oneof(fc.nat(700), json), method: fc.constantFrom('POST', 'GET') },
      ...{ path: fc.constantFrom(`hooks/${'p'.repeat(43)}`, '../x'), bodyChunk: fc.base64String() },
      ...{ last: json, ingressPaths: fc.oneof(fc.array(fc.constant('0'.repeat(64))), json) },
    },
    { requiredKeys: ['type'] },
  );
  const text = fc.oneof(
    fc.string(),
    json.map((one) => JSON.stringify(one)),
    known.map((one) => JSON.stringify(one)),
  );
  await holds(
    fc.property(text, (said) => {
      for (const parse of [parseCoreControl, parseRelayControl]) {
        const frame = parse(said);
        if (frame) expect(JSON.parse(said)).toEqual(frame);
      }
    }),
    RUNS_OF_FRAMES,
  );
});
const logger = { error: () => undefined } as never;
const PATH = `hooks/${'p'.repeat(43)}`;

it('relay: webhooks arrive whole, whatever the order of their frames', async () => {
  const body = fc.uint8Array({ maxLength: 60 });
  const parts = body.chain((all) => fc.tuple(fc.constant(all), pieces(all)));
  await holds(
    fc.property(fc.array(parts, { maxLength: 4 }), choices, async (all, numbers) => {
      const turn = taker(numbers);
      const taken: Buffer[] = [];
      const answers: unknown[] = [];
      const ingress = createIngress(
        { send: (text) => void answers.push(JSON.parse(String(text))) },
        {
          webhooks: {
            receive: async ({ body: whole }) => {
              taken.push(Buffer.from(whole));
              return 202;
            },
          },
          logger,
        },
      );
      const queues = all.map(([, chunks], at) =>
        chunks.map((chunk, n) => ({ id: at + 1, chunk, last: n === chunks.length - 1 })),
      );
      // The first frames come in the order of the ids, the rest as it falls.
      const order = queues.flatMap((queue) => queue.splice(0, 1));
      while (queues.some((queue) => queue.length > 0)) {
        const open = queues.filter((queue) => queue.length > 0);
        const next = open[turn(open.length)]?.shift();
        if (next) order.push(next);
      }
      for (const { id, chunk, last } of order)
        expect(
          ingress.receive({
            ...{ type: 'ingress', method: 'POST', path: PATH, headers: {} },
            ...{ ingressId: id, bodyChunk: Buffer.from(chunk).toString('base64'), last },
          }),
        ).toBe(true);
      await new Promise(setImmediate);
      expect(ingress.waiting).toBe(0);
      expect(taken.map((one) => one.toString('hex')).sort()).toEqual(
        all.map(([one]) => Buffer.from(one).toString('hex')).sort(),
      );
      expect(answers).toHaveLength(all.length);
    }),
  );
});

it('relay: frames in any order never hold more than the limit and get one answer for each webhook', async () => {
  const frame = fc.record({
    ingressId: fc.integer({ min: 1, max: 6 }),
    path: fc.constantFrom(PATH, `events/${'q'.repeat(43)}`),
    size: fc.nat(40),
    last: fc.boolean(),
    cancel: fc.boolean(),
  });
  await holds(
    fc.property(fc.array(frame, { maxLength: 30 }), async (frames) => {
      const answers: number[] = [];
      const ingress = createIngress(
        {
          send: (text) =>
            void answers.push((JSON.parse(String(text)) as { ingressId: number }).ingressId),
        },
        { webhooks: { receive: async () => 200 }, logger },
      );
      for (const { ingressId, path, size, last, cancel } of frames) {
        if (cancel) ingress.cancel(ingressId);
        const bodyChunk = Buffer.alloc(size).toString('base64');
        const one = { type: 'ingress', method: 'POST', headers: {} } as const;
        // A relay that does not keep to the protocol is left, so nothing after it counts.
        if (!ingress.receive({ ...one, ingressId, path, bodyChunk, last })) break;
        expect(ingress.waiting).toBeLessThanOrEqual(PENDING_BYTES);
      }
      await new Promise(setImmediate);
      expect(new Set(answers).size).toBe(answers.length);
    }),
  );
});

const PROLOGUE = prologueOf('https://koda.test');
const random = (length: number) => new Uint8Array(length).fill(7);

/** Both ends of a handshake with keys of the case. */
function ends(phone: Uint8Array, core: Uint8Array) {
  const keys = keyPairFrom(core);
  const options = { prologue: PROLOGUE, random };
  const initiator = new Initiator({ ...options, staticKey: keyPairFrom(phone) }, keys.publicKey);
  return { initiator, keys, responder: new Responder({ ...options, staticKey: keys }) };
}

it('handshake: both ends agree and carry any text, and a damaged message ends it', async () => {
  const text = fc.uint8Array({ maxLength: 200 });
  await holds(
    fc.property(
      secret,
      secret,
      text,
      text,
      fc.constantFrom('none', 'first', 'second', 'text'),
      choices,
      (phone, core, one, two, where, numbers) => {
        const next = taker(numbers);
        const { initiator, responder } = ends(phone, core);
        const broken = (bytes: Uint8Array) => {
          const copy = Uint8Array.from(bytes);
          const at = next(copy.length);
          if (next(2) === 0) return copy.slice(0, at);
          copy[at] = (copy[at] ?? 0) ^ (1 + next(255));
          return copy;
        };
        const first = initiator.write(one);
        if (where === 'first') {
          expect(() => responder.read(broken(first))).toThrow(NoiseError);
          return;
        }
        const read = responder.read(first);
        expect(read.payload).toEqual(Uint8Array.from(one));
        expect(read.remotePublicKey).toEqual(keyPairFrom(phone).publicKey);
        const answer = responder.write(two);
        if (where === 'second') {
          expect(() => initiator.read(broken(answer.message))).toThrow(NoiseError);
          return;
        }
        const back = initiator.read(answer.message);
        expect(back.payload).toEqual(Uint8Array.from(two));
        expect(back.transport.handshakeHash).toEqual(answer.transport.handshakeHash);
        const [sealed = new Uint8Array()] = back.transport.send(one);
        if (where === 'text') {
          expect(() => answer.transport.receive(broken(sealed))).toThrow(NoiseError);
          return;
        }
        expect(answer.transport.receive(sealed)).toEqual(Uint8Array.from(one));
        // The same message a second time is no message.
        expect(() => answer.transport.receive(sealed)).toThrow(NoiseError);
      },
    ),
  );
}, 60_000);

/** The connection of a stranger, with everything that the Core did to it. */
function stranger(core: Uint8Array, known: Uint8Array) {
  const seen = { closed: [] as number[], opened: 0, texts: [] as string[], broke: [] as unknown[] };
  const sent: Uint8Array[] = [];
  let say: (message: Uint8Array) => void = () => undefined;
  const link: RemoteLink = {
    ...{ source: '203.0.113.7', origin: 'https://koda.test', openedAt: 0, bufferedAmount: 0 },
    send: (message) => void sent.push(message),
    close: (code) => void seen.closed.push(code),
    onMessage: (listener) => {
      say = listener;
    },
    onClose: () => undefined,
  };
  const id = Buffer.from(keyPairFrom(known).publicKey).toString('hex');
  greet(link, {
    clock: new FakeClock(0),
    random,
    keys: keyPairFrom(core),
    hello: { coreBuildId: 'build', contractVersion: '0.12.0' },
    mayGreet: () => true,
    admit: (key) =>
      Buffer.from(key).toString('hex') === id
        ? { as: 'device', deviceId: 'device' }
        : { refused: 'unknown' },
    failed: () => undefined,
    broke: (error) => void seen.broke.push(error),
    open: () => {
      seen.opened += 1;
      return {
        receive: (text) => void seen.texts.push(Buffer.from(text).toString('utf8')),
        closed: () => undefined,
      };
    },
  });
  return { seen, sent, say: (message: Uint8Array) => say(message) };
}

it('handshake: only the owner of a known key gets a channel, whatever is sent and in whatever order', async () => {
  const step = fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom('hello', 'text', 'again' as const) },
    fc.uint8Array({ maxLength: 120 }),
    fc.record({ hello: fc.uint8Array({ minLength: 1, maxLength: 4 }) }),
  );
  const PHONE = new Uint8Array(32).fill(1);
  const CORE = new Uint8Array(32).fill(2);
  await holds(
    fc.property(fc.boolean(), fc.array(step, { maxLength: 6 }), (owner, steps) => {
      const { seen, sent, say } = stranger(CORE, owner ? PHONE : new Uint8Array(32).fill(3));
      const { initiator } = ends(PHONE, CORE);
      let transport: Transport | undefined;
      let first: Uint8Array | undefined;
      let honest = 0;
      for (const one of steps) {
        if (seen.closed.length > 0) break;
        if (one === 'hello' && !first) {
          first = initiator.write();
          say(first);
          const [answer] = sent;
          if (answer) transport = initiator.read(answer).transport;
        } else if (one === 'text' && transport) {
          honest += 1;
          for (const message of transport.send(Buffer.from('hello'))) say(message);
        } else if (one === 'again' && first) say(first);
        else if (one instanceof Uint8Array) say(one);
        else if (typeof one === 'object' && 'hello' in one)
          say(new Uint8Array(96 + one.hello.length));
      }
      expect(seen.broke).toEqual([]);
      expect(seen.closed.length).toBeLessThanOrEqual(1);
      expect(seen.opened).toBe(owner && honest > 0 ? 1 : 0);
      expect(seen.texts).toEqual(owner ? Array.from({ length: honest }, () => 'hello') : []);
    }),
  );
}, 60_000);

it('handshake: bytes that were changed are never taken for the message', async () => {
  const { initiator } = ends(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
  const first = initiator.write(Buffer.from('payload'));
  await holds(
    fc.property(damaged(first), (bytes) => {
      expect(() =>
        ends(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)).responder.read(bytes),
      ).toThrow(NoiseError);
    }),
  );
}, 60_000);
