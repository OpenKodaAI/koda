import type { Clock } from './clock';
import { createCrowd, createSourceRates } from './limits';
import type { Log } from './log';
import type { Pipe, PipeEvents } from './pipe';
import {
  RELAY_CLOSE,
  RELAY_LIMITS,
  encodeStream,
  type StreamFrame,
  type StreamKind,
} from './protocol';
import { createReader, type Reader } from './reader';

/**
 * The sockets of devices in one room while its Core is attached (L24 §5.8). Two pools: strangers
 * push each other out and live for five seconds, and only the Core moves a stream to the others.
 */

/** What may wait for a device that reads too slowly. The Core has the same limit for a direct one. */
export const DEVICE_WAITING_BYTES = 16 * 1024 * 1024;
/**
 * New sockets of one address in a second. The Core cannot tell the addresses apart and reads the
 * first messages of all of them, so one address must not use up what it has for everybody (R4894).
 */
export const OPENED_PER_SECOND = 20;
const LAST_ID = 0xffff_ffff;
const NOTHING: Uint8Array = new Uint8Array(0);

/** A Core can ask for any 16 bits. `ws` throws for a code that nobody may send. */
const sendable = (code = 0): number =>
  (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
  (code >= 3000 && code <= 4999)
    ? code
    : RELAY_CLOSE.done;

export interface StreamsDeps {
  clock: Clock;
  log: Log;
  /** Sends to the Core before anything else that waits. */
  toCore(frame: Uint8Array): void;
  congested(): boolean;
  firstId?: number;
}
interface Stream {
  readonly id: number;
  readonly device: Pipe;
  readonly reader: Reader;
  verified: boolean;
  /** Ends its time as a stranger. */
  leave(): void;
}

export function createStreams(deps: StreamsDeps) {
  const { clock, log } = deps;
  const live = new Map<number, Stream>();
  const strangers = createCrowd(RELAY_LIMITS.unverifiedStreams);
  const mayOpen = createSourceRates(clock, OPENED_PER_SECOND);
  let nextId = deps.firstId ?? 1;

  const tell = (kind: StreamKind, streamId: number, payload = NOTHING, code?: number) =>
    deps.toCore(encodeStream({ kind, streamId, payload, ...(code === undefined ? {} : { code }) }));

  function forget(stream: Stream): boolean {
    if (!live.delete(stream.id)) return false;
    stream.leave();
    stream.reader.stop();
    return true;
  }
  /** The relay ends it and says so on both sides. */
  function end(stream: Stream, code: number): void {
    if (!forget(stream)) return;
    stream.device.close(code);
    tell('close', stream.id, NOTHING, code);
  }

  return {
    /** Undefined when the numbers are used up. The room then needs a new socket of the Core. */
    open(device: Pipe, source: string): PipeEvents | undefined {
      if (!mayOpen(source)) {
        log.count('device.too_often');
        device.close(RELAY_CLOSE.tooMany);
        return { message: () => undefined, closed: () => undefined };
      }
      if (nextId > LAST_ID) return undefined;
      const id = nextId;
      nextId += 1;
      const stream: Stream = {
        id,
        device,
        verified: false,
        leave() {
          giveBack();
          cancel();
        },
        reader: createReader(clock, device, {
          known: () => stream.verified,
          congested: deps.congested,
          forward: (message) => tell('data', id, message),
        }),
      };
      const giveBack = strangers.enter(source, () => {
        log.count('device.pushed_out');
        end(stream, RELAY_CLOSE.tooMany);
      });
      const cancel = clock.setTimer(RELAY_LIMITS.unverifiedMs, () => {
        log.count('device.timed_out');
        end(stream, RELAY_CLOSE.again);
      });
      live.set(id, stream);
      log.count('device.opened');
      tell('open', id);
      return {
        message(data) {
          if (!live.has(id)) return;
          // Everything here is encrypted, so a text is not from a device.
          if (typeof data === 'string') end(stream, RELAY_CLOSE.refused);
          else stream.reader.add(data);
        },
        closed() {
          // How it ended is the device's own matter. The Core hears only that it did.
          if (forget(stream)) tell('close', id, NOTHING, RELAY_CLOSE.done);
        },
      };
    },
    /** `data` or `close` of the Core. A stream that is gone is no fault: the two crossed. */
    fromCore({ kind, streamId, code, payload }: StreamFrame): void {
      const stream = live.get(streamId);
      if (!stream) return;
      if (kind === 'close') {
        forget(stream);
        stream.device.close(sendable(code));
        return;
      }
      stream.device.send(payload);
      if (stream.device.waiting <= DEVICE_WAITING_BYTES) return;
      log.count('device.slow');
      end(stream, RELAY_CLOSE.slow);
    },
    verified(streamId: number): void {
      const stream = live.get(streamId);
      if (!stream || stream.verified) return;
      const others = [...live.values()].filter((one) => one.verified).length;
      if (others >= RELAY_LIMITS.verifiedStreams) {
        log.count('device.over_limit');
        end(stream, RELAY_CLOSE.tooMany);
        return;
      }
      stream.leave();
      stream.verified = true;
      log.count('device.verified');
      stream.reader.drain();
    },
    /** The Core reads again. */
    drain(): void {
      for (const stream of live.values()) stream.reader.drain();
    },
    /** The Core is gone, so nobody has to be told there. */
    endAll(code: number): void {
      for (const stream of [...live.values()]) if (forget(stream)) stream.device.close(code);
    },
    get size() {
      return live.size;
    },
  };
}
export type Streams = ReturnType<typeof createStreams>;
