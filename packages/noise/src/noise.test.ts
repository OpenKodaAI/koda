import {
  createCipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  Initiator,
  NoiseError,
  Responder,
  TEXT_BYTES,
  keyPairFrom,
  newKeyPair,
  sasOf,
  type RandomBytes,
  type Transport,
} from './index';
import vectors from './vectors.json';

const hex = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'));
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const utf8 = (value: string) => new TextEncoder().encode(value);
/** A source that hands out one key. The vectors name the short-lived keys. */
const only =
  (secret: Uint8Array): RandomBytes =>
  () =>
    secret;
const random: RandomBytes = (length) => Uint8Array.from(randomBytes(length));
const prologue = utf8('koda-remote-v1https://koda.example.org');

function pair(options: { clientPrologue?: Uint8Array; remote?: Uint8Array } = {}) {
  const core = newKeyPair(random);
  const device = newKeyPair(random);
  const client = new Initiator(
    { prologue: options.clientPrologue ?? prologue, staticKey: device, random },
    options.remote ?? core.publicKey,
  );
  return { core, device, client, server: new Responder({ prologue, staticKey: core, random }) };
}
function connected(): { client: Transport; server: Transport } {
  const { client, server } = pair();
  server.read(client.write());
  const { message, transport } = server.write();
  return { client: client.read(message).transport, server: transport };
}
const reason = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return error instanceof NoiseError ? error.reason : `other: ${String(error)}`;
  }
  return 'none';
};

describe('L24 AC 9: the published vectors of Noise IK', () => {
  it.each(vectors)('$source gives and reads the same bytes on both sides', (v) => {
    const client = new Initiator(
      {
        prologue: hex(v.initPrologue),
        staticKey: keyPairFrom(hex(v.initStatic)),
        random: only(hex(v.initEphemeral)),
      },
      hex(v.initRemoteStatic),
    );
    const server = new Responder({
      prologue: hex(v.respPrologue),
      staticKey: keyPairFrom(hex(v.respStatic)),
      random: only(hex(v.respEphemeral)),
    });
    const [first, second, ...rest] = v.messages.map(([payload = '', bytes = '']) => ({
      payload: hex(payload),
      bytes,
    }));
    if (!first || !second) throw new Error('A vector has two messages at least');
    const opening = client.write(first.payload);
    expect(text(opening)).toBe(first.bytes);
    const seen = server.read(opening);
    expect(seen.payload).toEqual(first.payload);
    expect(seen.remotePublicKey).toEqual(keyPairFrom(hex(v.initStatic)).publicKey);
    const reply = server.write(second.payload);
    expect(text(reply.message)).toBe(second.bytes);
    const answer = client.read(reply.message);
    expect(answer.payload).toEqual(second.payload);
    expect(answer.transport.handshakeHash).toEqual(reply.transport.handshakeHash);
    if ('handshakeHash' in v && v.handshakeHash)
      expect(text(reply.transport.handshakeHash)).toBe(v.handshakeHash);
    rest.forEach(({ payload, bytes }, at) => {
      const [from, to] =
        at % 2 === 0 ? [answer.transport, reply.transport] : [reply.transport, answer.transport];
      expect(text(from.seal(payload))).toBe(bytes);
      expect(to.open(hex(bytes))).toEqual(payload);
    });
  });

  it('agrees with the X25519 and the cipher of Node', () => {
    const secret = random(32);
    const other = newKeyPair(random);
    const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), secret]);
    const own = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
    const spki = (key: Uint8Array) =>
      createPublicKey({
        key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), key]),
        format: 'der',
        type: 'spki',
      });
    expect(createPublicKey(own).export({ format: 'der', type: 'spki' }).subarray(-32)).toEqual(
      Buffer.from(keyPairFrom(secret).publicKey),
    );
    // The first key of message 1 is HKDF of the shared secret, so its seal shows both.
    const shared = diffieHellman({ privateKey: own, publicKey: spki(other.publicKey) });
    expect(shared).toHaveLength(32);
    const name = Buffer.from('Noise_IK_25519_ChaChaPoly_SHA256');
    const mix = (...parts: Uint8Array[]) =>
      createHash('sha256').update(Buffer.concat(parts)).digest();
    const start = mix(name, prologue);
    const ephemeral = keyPairFrom(secret).publicKey;
    const ad = mix(mix(start, other.publicKey), ephemeral);
    const device = newKeyPair(random);
    const message = new Initiator(
      { prologue, staticKey: device, random: only(secret) },
      other.publicKey,
    ).write();
    const key = hkdfTwo(name, shared)[1];
    const cipher = createCipheriv('chacha20-poly1305', key, Buffer.alloc(12), {
      authTagLength: 16,
    });
    cipher.setAAD(ad, { plaintextLength: 32 });
    const sealed = Buffer.concat([cipher.update(device.publicKey), cipher.final()]);
    expect(text(message.subarray(32, 80))).toBe(
      Buffer.concat([sealed, cipher.getAuthTag()]).toString('hex'),
    );
  });
});

describe('L24 AC 8: what a handshake refuses', () => {
  it('ends for a device that has the key of another Core', () => {
    const { client, server } = pair({ remote: newKeyPair(random).publicKey });
    expect(reason(() => server.read(client.write()))).toBe('message');
    expect(reason(() => server.write())).toBe('state');
  });

  it('fails on the device when the answer comes from a Core with another key', () => {
    const { client } = pair();
    client.write();
    // The impostor has a key of its own, so the best it can send is the answer to somebody else.
    const impostor = pair();
    impostor.server.read(impostor.client.write());
    const { message } = impostor.server.write();
    expect(reason(() => client.read(message))).toBe('message');
    expect(reason(() => client.read(message))).toBe('state');
  });

  it('ends when the two sides stand on different origins', () => {
    const { client, server } = pair({
      clientPrologue: utf8('koda-remote-v1https://evil.example.org'),
    });
    expect(reason(() => server.read(client.write()))).toBe('message');
  });

  it('refuses every byte that was changed in both messages', () => {
    const { client, server } = pair();
    const first = client.write(utf8('hi'));
    for (let at = 0; at < first.length; at += 7) {
      const { core } = pair();
      const bytes = first.slice();
      bytes[at] = (bytes[at] ?? 0) ^ 1;
      const fresh = new Responder({ prologue, staticKey: core, random });
      expect(
        reason(() => fresh.read(bytes)),
        String(at),
      ).toBe('message');
    }
    server.read(first);
    const { message } = server.write(utf8('ok'));
    const bytes = message.slice();
    bytes[message.length - 1] = (bytes[message.length - 1] ?? 0) ^ 1;
    expect(reason(() => client.read(bytes))).toBe('message');
    expect(reason(() => client.read(message))).toBe('state');
  });

  it('refuses a key of small order, a short message and a step out of order', () => {
    for (const low of [
      new Uint8Array(32),
      hex('01' + '00'.repeat(31)),
      hex('e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800'),
      hex('ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'),
    ]) {
      expect(
        reason(() => pair({ remote: low }).client.write()),
        text(low),
      ).toBe('key');
      const { client, server } = pair();
      const message = client.write();
      message.set(low, 0);
      expect(
        reason(() => server.read(message)),
        text(low),
      ).toBe('key');
    }
    const { client, server } = pair();
    expect(reason(() => client.read(new Uint8Array(48)))).toBe('state');
    expect(reason(() => server.read(new Uint8Array(95)))).toBe('size');
    const again = pair();
    again.client.write();
    expect(reason(() => again.client.write())).toBe('state');
  });
});

describe('L24 AC 9: the messages after it', () => {
  it('carries texts of every size in both ways', () => {
    const { client, server } = connected();
    for (const size of [0, 1, 65_518, 65_519, 200_000]) {
      const value = random(size);
      const messages = client.send(value);
      expect(messages.every((message) => message.length <= 65_535)).toBe(true);
      const got = messages.map((message) => server.receive(message));
      expect(got.slice(0, -1).every((part) => part === null)).toBe(true);
      expect(got.at(-1)).toEqual(value);
      const back = server.send(value).map((message) => client.receive(message));
      expect(back.at(-1)).toEqual(value);
    }
  });

  it('ends at a message that was repeated, moved, left out or changed', () => {
    const cases: ((messages: Uint8Array[]) => Uint8Array[])[] = [
      ([a, b]) => [a, a, b] as Uint8Array[],
      ([a, b]) => [b, a] as Uint8Array[],
      ([, b]) => [b] as Uint8Array[],
      ([a = new Uint8Array()]) => [a.map((byte, at) => (at === 3 ? byte ^ 1 : byte))],
      ([a = new Uint8Array()]) => [a.subarray(0, 15)],
    ];
    for (const change of cases) {
      const { client, server } = connected();
      const sent = [client.send(utf8('one')), client.send(utf8('two'))].flat();
      const failed = reason(() => change(sent).forEach((message) => server.receive(message)));
      expect(['message', 'size']).toContain(failed);
      // Nothing that follows is read, a good one included.
      const next = client.send(utf8('three'))[0] ?? new Uint8Array();
      expect(reason(() => server.receive(next))).toBe('state');
      expect(reason(() => server.send(utf8('x')))).toBe('state');
    }
  });

  it('takes a new key after the agreed number of messages in each direction', () => {
    const { client, server } = connected();
    client.limit({ rekeyAfter: 3 });
    server.limit({ rekeyAfter: 3 });
    for (let n = 0; n < 10; n += 1) {
      const [message = new Uint8Array()] = client.send(utf8(String(n)));
      expect(server.receive(message)).toEqual(utf8(String(n)));
      if (n % 2 === 0) {
        const [back = new Uint8Array()] = server.send(utf8('b'));
        expect(client.receive(back)).toEqual(utf8('b'));
      }
    }
    const other = connected();
    other.client.limit({ rekeyAfter: 2 });
    const three = [1, 2, 3].map((n) => other.client.send(utf8(String(n)))[0] ?? new Uint8Array());
    expect(reason(() => three.forEach((message) => other.server.receive(message)))).toBe('message');
  });

  it('refuses a text over the limit from both ends and an endless one', () => {
    const { client, server } = connected();
    expect(reason(() => client.send(new Uint8Array(TEXT_BYTES + 1)))).toBe('size');
    server.limit({ textBytes: 100_000 });
    const messages = client.send(new Uint8Array(150_000));
    expect(reason(() => messages.forEach((message) => server.receive(message)))).toBe('size');
    const other = connected();
    const short = other.client.seal(Uint8Array.of(1, 65));
    expect(reason(() => other.server.receive(short))).toBe('message');
    const flag = connected();
    expect(reason(() => flag.server.receive(flag.client.seal(Uint8Array.of(2))))).toBe('message');
    const empty = connected();
    expect(reason(() => empty.server.receive(empty.client.seal(new Uint8Array())))).toBe('message');
  });

  it('L24 §5.4: shows the same six digits on both screens and others elsewhere', () => {
    const { client, server } = connected();
    expect(sasOf(client.handshakeHash)).toMatch(/^[0-9]{6}$/);
    expect(sasOf(client.handshakeHash)).toBe(sasOf(server.handshakeHash));
    const node = Buffer.from(
      hkdfSync('sha256', client.handshakeHash, new Uint8Array(), 'koda-sas', 8),
    ).readBigUInt64BE();
    expect(BigInt(sasOf(client.handshakeHash))).toBe(node % 1_000_000n);
    const others = new Set(
      Array.from({ length: 20 }, () => sasOf(connected().client.handshakeHash)),
    );
    expect(others.size).toBeGreaterThan(15);
  });

  it('gives each connection a hash of its own', () => {
    const one = connected();
    expect(one.client.handshakeHash).toEqual(one.server.handshakeHash);
    expect(connected().client.handshakeHash).not.toEqual(one.client.handshakeHash);
  });
});

/** The HKDF of Noise §4.3 with the HMAC of Node. */
function hkdfTwo(chainingKey: Uint8Array, input: Uint8Array): [Buffer, Buffer] {
  const mac = (key: Uint8Array, data: Uint8Array) => hmac(key, data);
  const temp = mac(chainingKey, input);
  const first = mac(temp, Uint8Array.of(1));
  return [first, mac(temp, Buffer.concat([first, Uint8Array.of(2)]))];
}
function hmac(key: Uint8Array, data: Uint8Array): Buffer {
  const block = Buffer.alloc(64);
  block.set(key);
  const pad = (value: number) => Buffer.from(block.map((byte) => byte ^ value));
  const inner = createHash('sha256').update(pad(0x36)).update(data).digest();
  return createHash('sha256').update(pad(0x5c)).update(inner).digest();
}
