import type { MainToDriver } from '@koda/contracts/computer-driver';
import type { Display } from '@koda/contracts/computer-bridge';
import { FakeMainClock } from '../fake-core.test-support';
import type { Shot } from './capture';
import { createComputer, type ComputerDeps } from './computer';
import type { DriverEvents } from './drivers';
import type { Box, WindowFacts } from './own-windows';
import { SIGN_CHANNELS, type Surface } from './surface';

/** Fakes of the system for the tests of this folder (imported only by `*.test.ts`). */
export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

export interface FakeDriver {
  posted: MainToDriver[];
  ports: string[];
  killed: boolean;
  /** Set to true: it takes messages and never answers. */
  hangs: boolean;
  say(message: unknown): void;
  exit(): void;
}

export interface FakeSurface extends Surface {
  name: string;
  sent: { channel: string; payload: unknown }[];
  boxes: Box[];
  shown: number;
  passes: boolean | undefined;
  closed: boolean;
  /** The preload speaks. */
  say(channel: string, payload?: unknown): void;
  crash(): void;
}

export function fakeSurface(name: string, box: Box, log: string[] = []): FakeSurface {
  const listeners = new Map<string, (payload: unknown) => void>();
  let gone: (() => void) | undefined;
  const surface: FakeSurface = {
    name,
    ready: Promise.resolve(),
    sent: [],
    boxes: [box],
    shown: 0,
    passes: undefined,
    closed: false,
    send(channel, payload) {
      surface.sent.push({ channel, payload });
      if (channel === SIGN_CHANNELS.text) queueMicrotask(() => surface.say(SIGN_CHANNELS.drawn));
    },
    on: (channel, listener) => void listeners.set(channel, listener),
    place: (next) => void surface.boxes.push(next),
    show() {
      surface.shown += 1;
      log.push(`${name} shown`);
    },
    passClicks: (pass) => void (surface.passes = pass),
    onGone: (listener) => void (gone = listener),
    close() {
      surface.closed = true;
      log.push(`${name} closed`);
    },
    say: (channel, payload) => listeners.get(channel)?.(payload),
    crash() {
      surface.closed = true;
      gone?.();
    },
  };
  return surface;
}

export const DISPLAY: Display = {
  id: '1',
  label: 'Screen',
  primary: true,
  x: 0,
  y: 0,
  widthPx: 8,
  heightPx: 4,
  scale: 1,
};

/** A picture in one colour, or with one other pixel. */
export function picture(
  { widthPx, heightPx }: { widthPx: number; heightPx: number },
  color: number,
  mark = false,
  displayId = '1',
): Shot {
  const pixels = new Uint32Array(widthPx * heightPx).fill(color);
  if (mark) pixels[0] = 0xffff00ff;
  return {
    displayId,
    size: { widthPx, heightPx },
    resize: (size) => picture(size, color, mark, displayId),
    pixels: () => new Uint8Array(pixels.buffer),
  };
}

export function computerRig(overrides: Partial<ComputerDeps<string>> = {}) {
  const clock = new FakeMainClock();
  const log: string[] = [];
  const lines: string[] = [];
  const drivers: FakeDriver[] = [];
  const surfaces: FakeSurface[] = [];
  const toCore: { message: { type: string }; port?: string }[] = [];
  const told: string[] = [];
  const killed: [number, number | null][] = [];
  const connected: Surface[] = [];
  const registered = new Map<string, () => void>();
  const state = {
    windows: { bounds: [], focused: false } as WindowFacts,
    displays: [DISPLAY],
    core: () => Promise.resolve({ ok: true }) as Promise<unknown>,
    /** Answers of a driver: how it handles each message. */
    driver: (fake: FakeDriver, message: MainToDriver) => {
      if (message.type === 'releaseAll') fake.say({ type: 'released' });
      if (message.type === 'selfTest') fake.say({ type: 'selfTest', id: message.id, ok: true });
      if (message.type === 'wasInjected')
        fake.say({ type: 'wasInjected', id: message.id, injected: false });
    },
    refuses: new Set<string>(),
    marks: 0,
    /** The place of a screen in points. Absent: that of the first one. */
    boxes: new Map<string, Box>(),
  };
  const open = (name: string) => (box: Box) => {
    const surface = fakeSurface(name, box, log);
    surfaces.push(surface);
    return surface;
  };
  const box = { x: 0, y: 0, width: 1280, height: 800 };
  const byId = (id: string) =>
    state.displays.some((d) => d.id === id) ? (state.boxes.get(id) ?? box) : undefined;
  const deps: ComputerDeps<string> = {
    clock,
    fork(events: DriverEvents) {
      const number = drivers.length + 1;
      log.push(`driver ${number} started`);
      const fake: FakeDriver = {
        posted: [],
        ports: [],
        killed: false,
        hangs: false,
        say: (message) => events.message(message),
        exit: () => events.exit(),
      };
      drivers.push(fake);
      return {
        post(message, ports = []) {
          fake.posted.push(message);
          fake.ports.push(...ports);
          if (message.type === 'releaseAll') log.push(`driver ${number} asked to release`);
          if (!fake.hangs) queueMicrotask(() => !fake.killed && state.driver(fake, message));
        },
        kill() {
          fake.killed = true;
          log.push(`driver ${number} killed`);
        },
      };
    },
    channel: () => ({ core: 'core-end', driver: 'driver-end' }),
    toCore: (message, port) => void toCore.push(port ? { message, port } : { message }),
    tellCore(by) {
      told.push(by);
      log.push(`core told ${by}`);
      return state.core();
    },
    shortcuts: {
      register(accelerator, fired) {
        if (accelerator === 'nonsense') throw new Error('unknown accelerator');
        if (state.refuses.has(accelerator) || registered.has(accelerator)) return false;
        registered.set(accelerator, fired);
        log.push(`+${accelerator}`);
        return true;
      },
      unregister(accelerator) {
        registered.delete(accelerator);
        log.push(`-${accelerator}`);
      },
      isRegistered: (accelerator) => registered.has(accelerator),
    },
    windows: () => state.windows,
    displays: () => state.displays,
    screens: {
      displayIds: () => state.displays.map(({ id }) => id),
      shots: async (size) => state.displays.map(({ id }) => picture(size, 0xff102030, true, id)),
    },
    sign: {
      open: open('sign'),
      displayBox: byId,
      text: (key, params = {}) => [key, ...Object.values(params)].join(' '),
      passesClicks: true,
    },
    shownKeys: (accelerator) => accelerator,
    panel: {
      open: open('panel'),
      workArea: byId,
      pointer: () => ({ x: 0, y: 0 }),
      connect: (surface) => void connected.push(surface),
    },
    async mark() {
      state.marks += 1;
      return () => void (state.marks -= 1);
    },
    permissions: {
      platform: 'linux',
      screen: () => 'granted',
      accessibility: () => true,
      askScreen: async () => undefined,
      askAccessibility: () => undefined,
      openSettings: async () => undefined,
    },
    killBrowser: (pid, pgid) => {
      killed.push([pid, pgid]);
      log.push(`browser ${pid} killed`);
    },
    log: (message) => void lines.push(message),
    ...overrides,
  };
  const computer = createComputer(deps);
  const call = computer.handlers;
  const lists = { log, lines, drivers, surfaces, toCore, told, killed, connected, registered };
  return {
    ...lists,
    clock,
    state,
    computer,
    call,
    /** A session with its sign, and a driver when asked. */
    async live(
      options: { driver?: boolean; sessionId?: `cus_${string}`; displayId?: string } = {},
    ) {
      const sessionId = options.sessionId ?? SESSION;
      await call['computer.indicator.show']({
        sessionId,
        agentName: 'Nova',
        displayId: options.displayId ?? '1',
        actionKey: null,
      });
      if (options.driver !== false) await call['computer.startDriver']({});
      return { driver: drivers.at(-1), sign: surfaces.at(-1) };
    },
  };
}

export const SESSION = 'cus_01J00000000000000000000001' as const;
export const OTHER = 'cus_01J00000000000000000000002' as const;
export const APPROVAL = 'apr_01J00000000000000000000001' as const;
