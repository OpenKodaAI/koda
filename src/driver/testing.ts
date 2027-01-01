import type { DriverPoint, DriverReply, DriverToMain } from '@koda/contracts/computer-driver';
import type { Device } from './device';
import { createDriver, type DriverDeps } from './driver';

/** A device that writes down what it did (only for `*.test.ts`). */
export function fakeDevice(start: DriverPoint = { x: 10, y: 10 }) {
  const calls: unknown[][] = [];
  /** `late`: how many looks still show the old place after a move, as on macOS. */
  const state = { at: start as DriverPoint | null, dropped: false, late: 0 };
  let ahead: { to: DriverPoint; looks: number } | undefined;
  const go = (to: DriverPoint) => {
    if (state.dropped) return;
    if (state.late > 0) ahead = { to, looks: state.late };
    else state.at = to;
  };
  const device: Device = {
    position: () => {
      if (ahead && (ahead.looks -= 1) < 0) {
        state.at = ahead.to;
        ahead = undefined;
      }
      return state.at;
    },
    move: (to) => (calls.push(['move', to.x, to.y]), go(to)),
    dragTo: (to) => (calls.push(['dragTo', to.x, to.y]), go(to)),
    button: (name, down) => void calls.push([down ? 'down' : 'up', name]),
    click: (name, count) => void calls.push(['click', name, count]),
    scroll: (dx, dy) => void calls.push(['scroll', dx, dy]),
    chord: (key, modifiers) => void calls.push(['chord', ...modifiers, key]),
    character: (character) => void calls.push(['character', character]),
    releaseAll: () => void calls.push(['releaseAll']),
  };
  return { device, calls, state };
}

export function driverRig(overrides: Partial<DriverDeps> = {}, at?: DriverPoint) {
  const fake = fakeDevice(at);
  const toMain: DriverToMain[] = [];
  const replies: DriverReply[] = [];
  let now = 1_000_000;
  /** What someone set the clock by. */
  let set = 0;
  let id = 0;
  const waiting = new Map<number, (reply: DriverReply) => void>();
  const driver = createDriver({
    open: async () => ({ device: fake.device }),
    now: () => now + set,
    monotonic: () => now,
    platform: 'linux',
    wait: async () => undefined,
    yield: async () => undefined,
    toMain: (message) => void toMain.push(message),
    ...overrides,
  });
  const port = {
    post(reply: DriverReply) {
      replies.push(reply);
      waiting.get(reply.id)?.(reply);
    },
  };
  return {
    ...fake,
    driver,
    toMain,
    replies,
    advance: (ms: number) => void (now += ms),
    now: () => now + set,
    setWall: (ms: number) => void (set = ms - now),
    /** Sends one request of the Core and waits for its answer. */
    ask(request: Record<string, unknown>): Promise<DriverReply> {
      id += 1;
      const mine = id;
      return new Promise((resolve) => {
        waiting.set(mine, resolve);
        driver.fromCore({ id: mine, ...request }, port);
      });
    },
    send: (raw: unknown) => driver.fromCore(raw, port),
    windows: (bounds: unknown[] | null = [], focused = false) =>
      driver.fromMain({ type: 'computer.windows', bounds, focused }),
  };
}

/** Lets every promise that is ready run. */
export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
