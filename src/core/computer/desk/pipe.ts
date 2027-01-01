import type { Readable, Writable } from 'node:stream';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import { driverCalls, type DriverCalls } from '../desktop/port';

/** The way to a `koda-desk`: a child of this Core, or a command over SSH. */
export interface DeskPipe {
  readonly stdin: Writable;
  readonly stdout: Readable;
  /** It ends then, and lets go of every key. */
  close(): void;
}

/** The version of the protocol between this file and `helpers/desk`. */
const PROTOCOL = 1;
/** One answer, and the way to the host and back. */
export const DESK_ANSWER_MS = 10_000;
/** It connects to the display before its first line. */
const READY_MS = 15_000;
const LINE_MAX = 64 * 1024;

const News = z.discriminatedUnion('event', [
  z.strictObject({ event: z.literal('ready'), protocol: z.literal(PROTOCOL) }),
  // An X server that does not answer.
  z.strictObject({ event: z.literal('no-display'), protocol: z.literal(PROTOCOL) }),
  // macOS and Windows: nobody is at the screen, or it is locked. There is no picture of that.
  z.strictObject({ event: z.literal('no-person'), protocol: z.literal(PROTOCOL) }),
  z.strictObject({ event: z.literal('stopped') }),
  z.strictObject({ event: z.literal('displays') }),
]);
type News = z.infer<typeof News>['event'];
/** What it says in place of `ready`. */
const REFUSED = {
  'no-display': 'computer.unsupported',
  'no-person': 'computer.unattended_denied',
} as const;
type Refusal = (typeof REFUSED)[keyof typeof REFUSED];
const Picture = z.object({ id: z.int(), ok: z.literal(true), value: z.object({ bytes: z.int() }) });

export interface DeskLine extends Pick<DriverCalls, 'ask'> {
  /** A picture of at most `limit` bytes. */
  picture(request: { op: 'capture'; display: string }, limit: number): Promise<Uint8Array>;
  close(): void;
}

/**
 * Reads the lines of a `koda-desk`. After the answer to `capture` comes the picture as it is, so
 * the bytes that follow are counted and never read as a line.
 */
export function connectDesk(deps: {
  pipe: DeskPipe;
  clock: Clock;
  onNews(news: Exclude<News, 'ready' | keyof typeof REFUSED>): void;
  /** It ended, hangs or talks nonsense. Called once, never after `close`. */
  onLost(): void;
}): Promise<DeskLine> {
  const { pipe, clock } = deps;
  let line: Buffer = Buffer.alloc(0);
  let picture: { id: number; left: number; parts: Buffer[] } | undefined;
  /** The picture that somebody waits for. Only one is asked for at a time. */
  let limit = 0;
  const calls = driverCalls({
    clock,
    send: (request) => void pipe.stdin.write(JSON.stringify(request) + '\n'),
    lose: () => lose(),
    answerMs: DESK_ANSWER_MS,
  });

  function drop(): boolean {
    if (!calls.end()) return false;
    picture = undefined;
    line = Buffer.alloc(0);
    pipe.close();
    return true;
  }
  let lose = (): void => {
    if (drop()) deps.onLost();
  };

  return new Promise<DeskLine>((resolve, reject) => {
    const cancel = clock.setTimer(READY_MS, () => lose());
    const early = lose;
    const refuse = (code: 'computer.driver_failed' | Refusal) => {
      cancel();
      drop();
      reject(new KodaError(code));
    };
    lose = () => refuse('computer.driver_failed');
    let ready = false;

    function news(event: News) {
      if (event === 'no-display' || event === 'no-person') return refuse(REFUSED[event]);
      if (event !== 'ready') {
        deps.onNews(event);
        return;
      }
      cancel();
      ready = true;
      lose = early;
      resolve({
        ask: calls.ask,
        async picture(request, most) {
          limit = most;
          return calls.ask(request, z.instanceof(Uint8Array));
        },
        close: () => void drop(),
      });
    }

    function read(text: string) {
      let said: unknown;
      try {
        said = JSON.parse(text);
      } catch {
        said = undefined;
      }
      const event = News.safeParse(said);
      if (event.success) return news(event.data.event);
      // The shell of a host can say something of its own before it starts the program.
      if (!ready) return;
      const shot = Picture.safeParse(said);
      if (!shot.success) {
        if (!calls.answer(said)) lose();
        return;
      }
      const { id, value } = shot.data;
      if (value.bytes < 1 || value.bytes > limit) return lose();
      limit = 0;
      picture = { id, left: value.bytes, parts: [] };
    }

    pipe.stdin.on('error', () => lose());
    for (const over of ['error', 'close', 'end']) pipe.stdout.on(over, () => lose());
    pipe.stdout.on('data', (data: Buffer) => {
      let rest = data;
      while (rest.length > 0) {
        if (picture) {
          const part = rest.subarray(0, picture.left);
          picture.parts.push(part);
          picture.left -= part.length;
          rest = rest.subarray(part.length);
          if (picture.left > 0) continue;
          const { id, parts } = picture;
          picture = undefined;
          calls.answer({ id, ok: true, value: Buffer.concat(parts) });
          continue;
        }
        const end = rest.indexOf(10);
        line = Buffer.concat([line, end < 0 ? rest : rest.subarray(0, end)]);
        if (line.length > LINE_MAX) return lose();
        if (end < 0) return;
        rest = rest.subarray(end + 1);
        const text = line.toString();
        line = Buffer.alloc(0);
        read(text);
      }
    });
  });
}
