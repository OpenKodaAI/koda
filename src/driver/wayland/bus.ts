import { connect, type Socket } from 'node:net';
import * as dbus from '@homebridge/dbus-native';
import * as z from 'zod';
import { busPaths, type Env } from './address';

/** The bus itself, as the sender of its own answers. */
export const BUS = 'org.freedesktop.DBus';
const BUS_PATH = '/org/freedesktop/DBus';
/** A bus answers in milliseconds. */
export const ANSWER_MS = 5_000;

const CALL = 1;
const RETURN = 2;
const ERROR = 3;
const SIGNAL = 4;

const Name = z.string().max(255);
/** The head of a message. The body is read by whoever knows its types. */
const MessageSchema = z.object({
  type: z.int(),
  serial: z.int().optional(),
  replySerial: z.int().optional(),
  sender: Name.optional(),
  path: z.string().max(1_024).optional(),
  interface: Name.optional(),
  member: Name.optional(),
  errorName: Name.optional(),
  signature: Name.optional(),
  body: z.array(z.unknown()).optional(),
});
export type BusMessage = z.infer<typeof MessageSchema>;

/** What a connection of the library is, which its own types leave out. */
interface WireConnection {
  message(message: object): void;
  on(event: 'message', listener: (message: unknown) => void): void;
  on(event: 'connect' | 'end', listener: () => void): void;
  on(event: 'error', listener: (error: unknown) => void): void;
}
export const { createConnection } = dbus as unknown as {
  createConnection(options: { stream: Socket; authMethods: string[] }): WireConnection;
};

export interface BusCall {
  destination: string;
  path: string;
  interface: string;
  member: string;
  signature?: string;
  body?: readonly unknown[];
}

/** An error of the bus or of the other side. Only its name, because a text can hold anything. */
export class BusError extends Error {
  constructor(readonly busName: string) {
    super(busName);
  }
}

export interface Bus {
  /** The name that the bus gave this process, `:1.42`. */
  readonly name: string;
  /** Resolves with the answer of the one that was called. Nobody else can answer. */
  call(call: BusCall, limitMs?: number): Promise<BusMessage>;
  /** Signals that reach this process, of every sender. */
  onSignal(listener: (message: BusMessage) => void): () => void;
  /** Tells the bus which signals to send. */
  watch(rule: string): Promise<void>;
  onClosed(listener: () => void): void;
  close(): void;
}

function socketAt(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const timer = setTimeout(() => socket.destroy(new Error('bus')), ANSWER_MS);
    socket.once('error', reject);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.off('error', reject);
      resolve(socket);
    });
    socket.once('close', () => clearTimeout(timer));
  });
}

async function firstSocket(env: Env): Promise<Socket> {
  for (const path of busPaths(env)) {
    try {
      return await socketAt(path);
    } catch {
      // The next address of the list.
    }
  }
  throw new BusError('koda.no_bus');
}

/** Connects to the session bus as this user (R4446). */
export async function connectBus(env: Env): Promise<Bus> {
  const socket = await firstSocket(env);
  const connection = createConnection({ stream: socket, authMethods: ['EXTERNAL'] });
  const waiting = new Map<number, { from: string; settle(message: BusMessage | null): void }>();
  const signals = new Set<(message: BusMessage) => void>();
  const closers = new Set<() => void>();
  let serial = 0;
  let closed = false;

  function shut() {
    if (closed) return;
    closed = true;
    socket.destroy();
    for (const { settle } of [...waiting.values()]) settle(null);
    for (const listener of [...closers]) listener();
  }
  connection.on('error', shut);
  connection.on('end', shut);
  socket.on('close', shut);

  connection.on('message', (raw) => {
    if (closed) return;
    const parsed = MessageSchema.safeParse(raw);
    if (!parsed.success) return shut();
    const message = parsed.data;
    if (message.type === SIGNAL) {
      for (const listener of [...signals]) listener(message);
      return;
    }
    if (message.type !== RETURN && message.type !== ERROR) return;
    const open = waiting.get(message.replySerial ?? 0);
    // The bus writes the sender, so another process cannot take a call that is not its own.
    if (open && message.sender === open.from) open.settle(message);
  });

  const call: Bus['call'] = ({ destination, body, ...rest }, limitMs = ANSWER_MS) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new BusError('koda.closed'));
      serial += 1;
      const mine = serial;
      const timer = setTimeout(() => {
        waiting.delete(mine);
        reject(new BusError('koda.no_answer'));
      }, limitMs);
      waiting.set(mine, {
        from: destination,
        settle(message) {
          clearTimeout(timer);
          waiting.delete(mine);
          if (message?.type === RETURN) resolve(message);
          else reject(new BusError(message ? (message.errorName ?? 'koda.error') : 'koda.closed'));
        },
      });
      try {
        connection.message({
          type: CALL,
          serial: mine,
          destination,
          ...rest,
          ...(body ? { body } : {}),
        });
      } catch {
        // The library refuses a value that does not fit its type, before a byte goes out.
        waiting.get(mine)?.settle(null);
      }
    });

  const toBus = (member: string, signature?: string, ...body: unknown[]) =>
    call({
      destination: BUS,
      path: BUS_PATH,
      interface: BUS,
      member,
      ...(signature ? { signature, body } : {}),
    });

  try {
    const hello = await toBus('Hello');
    const name = /^:[\w.-]+$/.exec(String(hello.body?.[0]))?.[0];
    if (!name) throw new BusError('koda.no_name');
    return {
      name,
      call,
      onSignal(listener) {
        signals.add(listener);
        return () => void signals.delete(listener);
      },
      watch: async (rule) => void (await toBus('AddMatch', 's', rule)),
      onClosed(listener) {
        if (closed) listener();
        else closers.add(listener);
      },
      close: shut,
    };
  } catch (error) {
    shut();
    throw error;
  }
}
