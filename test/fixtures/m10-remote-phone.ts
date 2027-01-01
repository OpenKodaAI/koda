import { randomBytes } from 'node:crypto';
import { connect as dial, createServer, type Socket } from 'node:net';
import { WebSocket } from 'ws';
import { RefusedTextSchema, type RefusedText } from '@koda/contracts/entities/remote';
import { Initiator, type KeyPair, type Transport } from '@koda/noise';

/** The phone's side of remote access (L24 §5.5), written from the document and not from the Core. */

export const random = (size: number) => Uint8Array.from(randomBytes(size));

export function freePort(): Promise<number> {
  const probe = createServer();
  return new Promise((resolve) => {
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}
/** macOS gives a program no other loopback address than 127.0.0.1 without a setting of the system. */
export const ONE_LOOPBACK = process.platform === 'darwin';

export interface Ended {
  code: number;
  reason: string;
}
export interface Phone {
  readonly ws: WebSocket;
  readonly ended: Promise<Ended>;
  readonly transport: Transport;
  readonly hello: unknown;
  say(text: string): void;
  hear(): Promise<string>;
  close(): void;
}
export interface PhoneOptions {
  port: number;
  origin: string;
  key: KeyPair;
  coreKey: Uint8Array;
  /** `wss` when the origin says so. The name of the certificate is not checked by this client. */
  headers?: Record<string, string>;
  /** TLS to the name in the origin, checked against this certificate. */
  ca?: string;
  /** Another address of this computer to come from (127.0.0.2), where it has one (`ONE_LOOPBACK`). */
  from?: string;
}

export function openSocket(options: Omit<PhoneOptions, 'key' | 'coreKey'>) {
  const url = new URL(options.origin);
  const { ca } = options;
  const scheme =
    ca !== undefined || (url.protocol === 'https:' && url.hostname.endsWith('.local'))
      ? 'wss'
      : 'ws';
  // Over a relay the origin of the pairing has the path of the room.
  const path = `${url.pathname}rpc`;
  const ws = new WebSocket(`${scheme}://127.0.0.1:${options.port.toString()}${path}`, {
    origin: url.origin,
    headers: { Host: url.host, ...options.headers },
    ...(ca === undefined ? { rejectUnauthorized: false } : { ca, servername: url.hostname }),
    perMessageDeflate: false,
    ...(options.from === undefined ? {} : { localAddress: options.from }),
  });
  const ended = new Promise<Ended>((resolve) => {
    ws.on('error', (error) => resolve({ code: 0, reason: error.message }));
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  const opened = new Promise<boolean>((resolve) => {
    ws.once('open', () => resolve(true));
    void ended.then(() => resolve(false));
  });
  const messages: Buffer[] = [];
  const waiting: ((message: Buffer | undefined) => void)[] = [];
  ws.on('message', (data: Buffer) => {
    const next = waiting.shift();
    if (next) next(data);
    else messages.push(data);
  });
  void ended.then(() => waiting.splice(0).forEach((next) => next(undefined)));
  const message = () =>
    new Promise<Buffer | undefined>((resolve) => {
      const first = messages.shift();
      if (first) resolve(first);
      else if (ws.readyState >= WebSocket.CLOSING) resolve(undefined);
      else waiting.push(resolve);
    });
  return { ws, ended, opened, message };
}

/** The phone up to the end of the handshake. What the Core refuses is in `ended`. */
export async function connect(options: PhoneOptions): Promise<Phone | Ended> {
  const { ws, ended, opened, message } = openSocket(options);
  if (!(await opened)) return ended;
  const initiator = new Initiator(
    { prologue: Buffer.from(`koda-remote-v1${options.origin}`), staticKey: options.key, random },
    options.coreKey,
  );
  ws.send(initiator.write());
  const answer = await message();
  if (!answer) return ended;
  const { transport, payload } = initiator.read(answer);
  const hello: unknown = JSON.parse(Buffer.from(payload).toString('utf8'));
  return {
    ws,
    ended,
    transport,
    hello,
    say(text) {
      for (const one of transport.send(Buffer.from(text, 'utf8'))) ws.send(one);
    },
    async hear() {
      for (;;) {
        const next = await message();
        if (!next) throw new Error('the connection ended');
        const text = transport.receive(next);
        if (text) return Buffer.from(text).toString('utf8');
      }
    },
    close: () => ws.close(),
  };
}
/** Fails the test when the Core refused the phone. */
export async function connected(options: PhoneOptions): Promise<Phone> {
  const phone = await connect(options);
  if ('code' in phone) throw new Error(`refused: ${phone.code.toString()} ${phone.reason}`);
  return phone;
}

/** What the Core says to a key that it knew, once the phone showed that it has it (R4788). */
export async function turnedAway(
  options: PhoneOptions,
): Promise<{ word: RefusedText; ended: Ended }> {
  const phone = await connected(options);
  phone.say('x');
  const word = RefusedTextSchema.parse(JSON.parse(await phone.hear()));
  return { word, ended: await phone.ended };
}

/** One plain request, byte for byte, and all of the answer. */
export function ask(port: number, text: string): Promise<string> {
  return new Promise((resolve) => {
    const socket: Socket = dial(port, '127.0.0.1', () => socket.write(text));
    let answer = '';
    socket.on('data', (data) => (answer += data.toString('latin1')));
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(answer));
  });
}
/**
 * A connection that says nothing. A system whose queue is full turns one away before it is there
 * (Windows does so with a crowd), and then it knocks again: nobody would hear of it otherwise.
 */
export async function silent(port: number): Promise<{ socket: Socket; closed: Promise<void> }> {
  for (let tries = 1; ; tries += 1) {
    const socket = dial(port, '127.0.0.1');
    const closed = new Promise<void>((done) => socket.once('close', () => done()));
    const code = await new Promise<string | undefined>((said) => {
      socket.once('connect', () => said(undefined));
      socket.on('error', (error: NodeJS.ErrnoException) => said(error.code ?? 'unknown'));
    });
    if (code === undefined) return { socket, closed };
    if (tries === 20) throw new Error(`turned away: ${code}`);
  }
}
/** Lets the sockets of this machine move. */
export const turns = async (count = 20): Promise<void> => {
  for (let i = 0; i < count; i += 1) await new Promise<void>((next) => setImmediate(next));
};
export async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000 && !condition(); i += 1) await turns(1);
  if (!condition()) throw new Error('it did not happen');
}
