import { Buffer } from 'node:buffer';
import { connect, type Socket } from 'node:net';
import type { DisplayAddress } from './authority';
import { readSetup, setupRequest, type Setup } from './wire';

const MAPPING_NOTIFY = 34;
const GENERIC_EVENT = 35;
/** No answer of a display is close to this. */
const MAX_REPLY = 4 * 1024 * 1024;
/** A display that does not answer has gone. */
const REPLY_MS = 2_000;

/** A connection to the X server for one request after another. */
export interface XConnection {
  readonly setup: Setup;
  /** Without an answer. */
  send(request: Buffer): void;
  ask(request: Buffer): Promise<Buffer>;
  /** The keyboard changed since the last call. */
  keyboardChanged(): boolean;
  close(): void;
}

const socketOf = ({ host, number }: DisplayAddress): Socket =>
  host === null
    ? connect(`/tmp/.X11-unix/X${number}`)
    : connect({ host, port: 6_000 + number, noDelay: true });

export function openDisplay(address: DisplayAddress, cookie: Buffer | null): Promise<XConnection> {
  const socket = socketOf(address);
  let received = Buffer.alloc(0);
  let setup: Setup | undefined;
  let changed = false;
  let waiting: ((reply: Buffer | null) => void)[] = [];
  let failed = false;

  return new Promise((resolve, reject) => {
    const fail = () => {
      if (failed) return;
      failed = true;
      socket.destroy();
      const open = waiting;
      waiting = [];
      for (const settle of open) settle(null);
      reject(new Error('display'));
    };
    const timer = setTimeout(fail, REPLY_MS);

    const connection = (ready: Setup): XConnection => ({
      setup: ready,
      send(request) {
        if (failed) throw new Error('display');
        socket.write(request);
      },
      ask(request) {
        return new Promise((answer, refuse) => {
          if (failed) return refuse(new Error('display'));
          const late = setTimeout(fail, REPLY_MS);
          waiting.push((reply) => {
            clearTimeout(late);
            if (reply) answer(reply);
            else refuse(new Error('display'));
          });
          socket.write(request);
        });
      },
      keyboardChanged() {
        const was = changed;
        changed = false;
        return was;
      },
      close: fail,
    });

    /** One message from the front of what came, or false when it is not complete. */
    function next(): boolean {
      if (!setup) {
        if (received.length < 8) return false;
        const end = 8 + received.readUInt16LE(6) * 4;
        if (received.readUInt8(0) !== 1) return (fail(), false);
        if (received.length < end) return false;
        setup = readSetup(received.subarray(8, end));
        received = received.subarray(end);
        clearTimeout(timer);
        resolve(connection(setup));
        return true;
      }
      if (received.length < 32) return false;
      const kind = received.readUInt8(0) & 0x7f;
      const long = kind === 1 || kind === GENERIC_EVENT;
      const end = 32 + (long ? received.readUInt32LE(4) * 4 : 0);
      if (end > MAX_REPLY) return (fail(), false);
      if (received.length < end) return false;
      const message = received.subarray(0, end);
      received = received.subarray(end);
      // An error belongs to a request that nobody waits for, so nothing after it can be trusted.
      if (kind === 0) return (fail(), false);
      if (kind === 1) waiting.shift()?.(message);
      else if (kind === MAPPING_NOTIFY) changed = true;
      return true;
    }

    socket.on('data', (part: Buffer) => {
      received = Buffer.concat([received, part]);
      while (!failed && next());
    });
    socket.on('error', fail);
    socket.on('close', fail);
    socket.write(setupRequest(cookie));
  });
}
