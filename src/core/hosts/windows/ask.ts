import type { Readable } from 'node:stream';
import * as z from 'zod';
import { KodaError, type CancelTimer, type Clock } from '../../kernel';
import type { HostChannel, HostLink } from '../ports';
import { WINDOWS_COMMAND } from '../script';
import type { Tier, Words } from './launch';

/** Questions to a supervisor whose answers are lines of JSON (L24b §5.30). */

const IDLE_MS = 30_000;
/** A supervisor that is there answers at once. The others read or write a whole tree. */
const QUICK_MS = 30_000;
const LONG_MS = 10 * 60_000;
const LONG = new Set(['list', 'move', 'copy']);
/** A folder with a hundred thousand names is one line. */
const MAX_LINE = 64 * 1024 * 1024;

/** The lines of a stream, as they come. A line without an end is no answer. */
export function eachLine(from: Readable, give: (line: string) => void): void {
  let held: Buffer[] = [];
  let size = 0;
  from.on('data', (chunk: Buffer) => {
    let at = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, at)) {
      const line = Buffer.concat([...held, chunk.subarray(at, end)]).toString('utf8');
      held = [];
      size = 0;
      at = end + 1;
      give(line.replace(/\r$/, ''));
    }
    if (at < chunk.length) held.push(chunk.subarray(at));
    size += chunk.length - at;
    if (size > MAX_LINE) from.destroy();
  });
}

export const jsonOf = (line: string): unknown => {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
};

/** The names that a refusal has (`request.c`), as Node calls such a failure. */
const CODES: Readonly<Record<string, string>> = {
  not_found: 'ENOENT',
  denied: 'EACCES',
  exists: 'EEXIST',
  in_use: 'EBUSY',
  other_volume: 'EXDEV',
};
const Refusal = z.object({ error: z.string() });

export function failureOf(answer: unknown): unknown {
  const refusal = Refusal.safeParse(answer);
  if (!refusal.success) return undefined;
  const { error } = refusal.data;
  if (error === 'path') return new KodaError('guardrail.invalid_path', { detail: 'windows path' });
  if (error === 'disk_full') return new KodaError('host.disk_full');
  // Links need Developer Mode or a right of an administrator on Windows.
  if (error === 'privilege')
    return new KodaError('tool.unavailable', { params: { reason: 'symlink_privilege' } });
  const code = CODES[error] ?? 'EIO';
  return Object.assign(new Error(code), { code });
}

/** One question over a channel of its own, for what a stop or a look must not wait for. */
export async function askOnce(
  link: Pick<HostLink, 'exec'>,
  clock: Clock,
  tier: Tier,
  words: Words,
  request: object,
  use: { class: 'control' | 'short'; timeoutMs: number },
): Promise<unknown> {
  const channel = await link.exec(WINDOWS_COMMAND, { class: use.class });
  channel.stdin.on('error', () => undefined);
  channel.stderr.resume();
  let cancel: CancelTimer = () => undefined;
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const none = () => reject(new KodaError('host.unreachable', { detail: words.join(' ') }));
      cancel = clock.setTimer(use.timeoutMs, none);
      eachLine(channel.stdout, (line) => {
        const answer = jsonOf(line);
        if (answer !== undefined) resolve(answer);
      });
      channel.exited.then(none, reject);
      channel.stdin.write(tier.start(words) + JSON.stringify(request) + '\n');
    });
  } finally {
    cancel();
    channel.close();
  }
}

interface Waiting {
  limitMs: number;
  resolve(answer: unknown): void;
  reject(error: unknown): void;
}

/**
 * File questions one after the other over one channel. It goes after a while without any, so that
 * it lets an unused link end. A question without an answer takes the channel with it: the answers
 * have no names, only the order of the questions (R5560).
 */
export function createFileQuestions(
  link: Pick<HostLink, 'exec'>,
  clock: Clock,
  tier: () => Promise<Tier>,
) {
  type Open = { channel: HostChannel; put(one: Waiting, request: object): void };
  let open: Promise<Open> | undefined;
  let busy = 0;
  let cancelIdle: CancelTimer = () => undefined;

  async function begin(left: () => void): Promise<Open> {
    const start = (await tier()).start(['fs']);
    const channel = await link.exec(WINDOWS_COMMAND, { class: 'long' });
    const waiting: Waiting[] = [];
    let cancel: CancelTimer = () => undefined;
    const gone = (error: unknown) => {
      cancel();
      left();
      for (const one of waiting.splice(0)) one.reject(error);
    };
    const none = () => new KodaError('host.unreachable', { detail: 'fs' });
    /** Only the first question counts: the others wait for it. */
    const watch = () => {
      cancel();
      const first = waiting[0];
      if (!first) return;
      cancel = clock.setTimer(first.limitMs, () => {
        gone(none());
        channel.close();
      });
    };
    channel.stdin.on('error', () => undefined);
    channel.stderr.resume();
    eachLine(channel.stdout, (line) => {
      const answer = jsonOf(line);
      if (answer === undefined) return;
      waiting.shift()?.resolve(answer);
      watch();
    });
    channel.exited.then(() => gone(none()), gone);
    channel.stdin.write(start);
    return {
      channel,
      put(one, request) {
        waiting.push(one);
        if (waiting.length === 1) watch();
        channel.stdin.write(JSON.stringify(request) + '\n');
      },
    };
  }

  return async function ask(request: { op: string } & Record<string, unknown>): Promise<unknown> {
    busy += 1;
    cancelIdle();
    try {
      if (!open) {
        // A channel that ends late must not take the place of a newer one.
        const left = () => {
          if (open === mine) open = undefined;
        };
        const mine = begin(left);
        open = mine;
        mine.catch(left);
      }
      const { channel, put } = await open;
      const answer = await new Promise<unknown>((resolve, reject) => {
        if (!channel.stdin.writable) return reject(new KodaError('host.offline'));
        put({ limitMs: LONG.has(request.op) ? LONG_MS : QUICK_MS, resolve, reject }, request);
      });
      const failure = failureOf(answer);
      if (failure !== undefined) throw failure;
      return answer;
    } finally {
      busy -= 1;
      if (busy === 0)
        cancelIdle = clock.setTimer(IDLE_MS, () => {
          const last = open;
          open = undefined;
          last?.then(({ channel }) => channel.stdin.end()).catch(() => undefined);
        });
    }
  };
}
export type AskFiles = ReturnType<typeof createFileQuestions>;
