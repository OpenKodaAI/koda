import type { Clock } from './clock';
import { createLog } from './log';
import type { Pipe } from './pipe';
import { decodeStream, encodeStream, type StreamFrame } from './protocol';
import { createRooms, roomIdOf } from './rooms';

/** Tests only: a clock that a test moves and sockets without a network. */
export function fakeClock(start = 1_000_000) {
  let now = start;
  const timers = new Set<{ at: number; fn: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimer(ms, fn) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  };
  return {
    ...clock,
    pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const [next] = [...timers].filter(({ at }) => at <= end).sort((a, b) => a.at - b.at);
        if (!next) break;
        timers.delete(next);
        now = Math.max(now, next.at);
        next.fn();
      }
      now = end;
    },
    get timers() {
      return timers.size;
    },
  };
}
export type FakeClock = ReturnType<typeof fakeClock>;

/** `slow`: nothing leaves until `flush`. */
export function fakePipe({ slow = false } = {}) {
  const got: (string | Uint8Array)[] = [];
  const queue: { data: string | Uint8Array; sent?: (() => void) | undefined }[] = [];
  const state = { slow, paused: false, closed: undefined as number | undefined };
  const size = (data: string | Uint8Array) => data.length;
  const pipe: Pipe = {
    send(data, sent) {
      if (state.closed !== undefined) return;
      queue.push({ data, sent });
      if (!state.slow) flush();
    },
    get waiting() {
      return queue.reduce((sum, { data }) => sum + size(data), 0);
    },
    pause: () => void (state.paused = true),
    resume: () => void (state.paused = false),
    close: (code) => void (state.closed ??= code),
  };
  function flush(count = Infinity): void {
    for (let left = count; left > 0; left -= 1) {
      const next = queue.shift();
      if (!next) return;
      got.push(next.data);
      next.sent?.();
    }
  }
  return {
    pipe,
    state,
    got,
    flush,
    get streams() {
      return got.flatMap((data) => (typeof data === 'string' ? [] : [decodeStream(data)]));
    },
    get controls() {
      return got.flatMap((data) =>
        typeof data === 'string' ? [JSON.parse(data) as Record<string, unknown>] : [],
      );
    },
  };
}

export const KEY = 'k'.repeat(43);
export const ROOM = roomIdOf(KEY);

export function rig(allowed: readonly string[] = [ROOM]) {
  const clock = fakeClock();
  const lines: string[] = [];
  const log = createLog(clock, (line) => lines.push(line));
  const rooms = createRooms({ clock, log, allowed });
  function core(attach: Record<string, unknown> = {}, options: { slow?: boolean } = {}) {
    const socket = fakePipe();
    const events = rooms.core(socket.pipe, 'core');
    const say = (frame: Record<string, unknown>) => events.message(JSON.stringify(frame));
    say({ type: 'attach', v: 1, roomKey: KEY, ...attach });
    socket.state.slow = options.slow ?? false;
    return Object.assign(socket, {
      events,
      say,
      stream: (frame: StreamFrame) => events.message(encodeStream(frame)),
      verify: (streamId: number) => say({ type: 'stream-verified', streamId }),
    });
  }
  function device(source = 'phone', room = ROOM) {
    const socket = fakePipe();
    const events = rooms.device(room, socket.pipe, source);
    return Object.assign(socket, {
      refused: events === undefined,
      say: (data: string | Uint8Array) => events?.message(data),
      leave: () => events?.closed(),
    });
  }
  return { clock, log, lines, rooms, core, device };
}
