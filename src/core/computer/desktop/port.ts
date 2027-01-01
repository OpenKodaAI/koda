import {
  DriverActivitySchema,
  DriverNoticeSchema,
  DriverOpenedSchema,
  DriverPointSchema,
  DriverReplySchema,
  type DriverRequest,
  type InputBackend,
} from '@koda/contracts/computer-driver';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import type { DriverEnd, InputDriver } from '../ports';

/** One end of the channel of a driver process, as Electron gives it to a utility process. */
export interface DriverPort {
  postMessage(value: unknown): void;
  on(event: 'message', listener: (event: unknown) => void): void;
  on(event: 'close', listener: () => void): void;
  start?(): void;
  close(): void;
}

/** A `DriverRequest` without its number. */
export type DriverAsk = DriverRequest extends infer R
  ? R extends unknown
    ? Omit<R, 'id'>
    : never
  : never;

/** A driver that is silent for so long hangs. Main can kill it, the Core cannot. */
const ANSWER_MS = 5_000;
/** A portal asks the person while it opens. */
const OPEN_MS = 120_000;
/** The slowest keyboard of the contract on top. */
const PER_CHARACTER_MS = 250;

const failed = () => new KodaError('computer.driver_failed');
const Nothing = z.unknown().transform(() => undefined);
const Cursor = DriverPointSchema.nullable();

/** The device, and what a portal gives with it. */
export type OpenedDriver = z.infer<typeof DriverOpenedSchema> & { driver: InputDriver };

/** A request to a driver, or to `koda-desk`, which knows some more. */
export interface DeskAsk {
  readonly op: string;
  readonly [name: string]: unknown;
}

export interface DriverCalls {
  /** `limitMs`: absent, the one of a driver on this computer. */
  ask<T>(request: DeskAsk, schema: z.ZodType<T>, limitMs?: number): Promise<T>;
  /** False: this is no answer of a driver. */
  answer(reply: unknown): boolean;
  /** Nothing is asked and nothing is answered from now on. False: it was so before. */
  end(): boolean;
}

/** Questions with a number, and the answer that belongs to each. */
export function driverCalls(deps: {
  clock: Clock;
  send(request: { id: number; op: string }): void;
  /** It hangs or talks nonsense. */
  lose(): void;
  answerMs?: number;
}): DriverCalls {
  const { clock, lose, answerMs = ANSWER_MS } = deps;
  const waiting = new Map<
    number,
    { resolve(value: unknown): void; reject(error: KodaError): void }
  >();
  let lastId = 0;
  let closed = false;

  return {
    ask(request, schema, limitMs = answerMs) {
      if (closed) return Promise.reject(failed());
      lastId += 1;
      const id = lastId;
      return new Promise<unknown>((resolve, reject) => {
        const done = () => {
          cancel();
          waiting.delete(id);
        };
        const cancel = clock.setTimer(limitMs, () => {
          done();
          reject(failed());
          lose();
        });
        waiting.set(id, {
          resolve: (value) => (done(), resolve(value)),
          reject: (error) => (done(), reject(error)),
        });
        try {
          deps.send({ id, ...request });
        } catch {
          done();
          reject(failed());
        }
      }).then((value) => {
        const parsed = schema.safeParse(value);
        if (parsed.success) return parsed.data;
        lose();
        throw failed();
      });
    },
    answer(data) {
      const reply = DriverReplySchema.safeParse(data);
      if (!reply.success) return false;
      const open = waiting.get(reply.data.id);
      if (reply.data.ok) open?.resolve(reply.data.value);
      else open?.reject(new KodaError(reply.data.code));
      return true;
    },
    end() {
      if (closed) return false;
      closed = true;
      for (const { reject } of [...waiting.values()]) reject(failed());
      waiting.clear();
      return true;
    },
  };
}

/** `answerMs`: what one action may take. */
export function inputDriver(
  backend: InputBackend,
  ask: DriverCalls['ask'],
  answerMs = ANSWER_MS,
): InputDriver {
  const act = (request: DriverAsk, limitMs = answerMs) => ask(request, Nothing, limitMs);
  return {
    backend,
    cursor: () => ask({ op: 'cursor' }, Cursor),
    move: (to) => act({ op: 'move', to }),
    click: (at, button, count) => act({ op: 'click', at, button, count }),
    down: (at, button) => act({ op: 'down', at, button }),
    up: (at, button) => act({ op: 'up', at, button }),
    drag: (from, to) => act({ op: 'drag', from, to }),
    scroll: (at, dx, dy) => act({ op: 'scroll', at, dx: Math.round(dx), dy: Math.round(dy) }),
    type: (text, delayMs) =>
      act({ op: 'type', text, delayMs }, answerMs + text.length * PER_CHARACTER_MS),
    key: (chord) => act({ op: 'key', chord: [...chord] }),
    releaseAll: () => act({ op: 'releaseAll' }),
    activity: () => ask({ op: 'activity' }, DriverActivitySchema),
  };
}

/** An `InputDriver` whose device is in another process (L23 §5.4). */
export interface DriverConnection {
  readonly epoch: number;
  open(backend: InputBackend, restoreToken?: string): Promise<OpenedDriver>;
  close(): void;
}

export function connectDriver(deps: {
  epoch: number;
  port: DriverPort;
  clock: Clock;
  /** Called once, never after `close`. */
  onLost(how: DriverEnd): void;
}): DriverConnection {
  const { port } = deps;
  const calls = driverCalls({
    clock: deps.clock,
    send: (request) => port.postMessage(request),
    lose: () => lose(),
  });
  function drop(): boolean {
    if (!calls.end()) return false;
    port.close();
    return true;
  }
  const lose = (how: DriverEnd = 'died') => {
    if (drop()) deps.onLost(how);
  };

  port.on('close', () => lose());
  port.on('message', (event) => {
    const data =
      typeof event === 'object' && event !== null && 'data' in event ? event.data : event;
    // Nothing is heard after it. Main ends a driver that stays, with the session.
    if (DriverNoticeSchema.safeParse(data).success) return lose('ended');
    if (!calls.answer(data)) lose();
  });
  port.start?.();

  return {
    epoch: deps.epoch,
    async open(backend, restoreToken) {
      const opened = await calls.ask(
        { op: 'open', backend, ...(restoreToken ? { restoreToken } : {}) } satisfies DriverAsk,
        DriverOpenedSchema,
        OPEN_MS,
      );
      return { ...opened, driver: inputDriver(backend, calls.ask) };
    },
    close: () => void drop(),
  };
}
