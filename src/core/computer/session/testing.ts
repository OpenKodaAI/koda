import { createHash } from 'node:crypto';
import type { Display } from '@koda/contracts/computer-bridge';
import type { DriverPoint } from '@koda/contracts/computer-driver';
import type { BridgeParams, BridgeResult } from '@koda/contracts/host-bridge';
import type { ComputerSessionView } from '@koda/contracts/entities/computer';
import { COMPUTER_EVENT_PAYLOADS } from '@koda/contracts/entities/computer-events';
import { parseEventPayload } from '@koda/contracts/events';
import type { ChangeFeed, Db } from '../../db';
import { KodaError, type FakeClock, type IdGenerator, type Logger } from '../../kernel';
import { settleOnClock } from '../../kernel/testing';
import type { Frames } from '../frames';
import { DEFAULT_LIMITS, pictureSize } from '../frames/scale';
import { screen } from '../frames/testing';
import type { ComputerActor, DesktopHost, DriverEnd, InputDriver } from '../ports';
import type { DesktopPlatform, SessionBrowser, SessionDeps, StartApproval } from './ports';
import { createSessions } from './service';

/** Small stand-ins for the sessions, also for the tools of computer use. Not in `index.ts`. */

/** A driver that remembers what it was told. The idle time follows its own events, as X11 does. */
export function fakeDriver(clock: FakeClock) {
  const calls: { op: string; args: readonly unknown[] }[] = [];
  const state = {
    cursor: { x: 10, y: 10 } as DriverPoint,
    /** Both on the clock that nobody sets. */
    injectedAt: null as number | null,
    lastInput: clock.monotonic() - 3_600_000,
    /** Runs before each call: a hang, a failure, or a person that acts meanwhile. */
    before: (_op: string): Promise<void> | void => undefined,
  };
  const inject = async (op: string, args: readonly unknown[], to?: DriverPoint) => {
    await state.before(op);
    calls.push({ op, args });
    state.injectedAt = state.lastInput = clock.monotonic();
    if (to) state.cursor = to;
  };
  const driver: InputDriver = {
    backend: 'robotjs',
    cursor: async () => state.cursor,
    move: (to) => inject('move', [to], to),
    click: (at, button, count) => inject('click', [at, button, count], at),
    down: (at, button) => inject('down', [at, button], at),
    up: (at, button) => inject('up', [at, button], at),
    drag: (from, to) => inject('drag', [from, to], to),
    scroll: (at, dx, dy) => inject('scroll', [at, dx, dy], at),
    type: (text, delayMs) => inject('type', [text, delayMs]),
    key: (chord) => inject('key', [chord]),
    releaseAll: async () => void calls.push({ op: 'releaseAll', args: [] }),
    activity: async () => ({
      lastInjectedAt:
        state.injectedAt === null ? null : clock.now() - (clock.monotonic() - state.injectedAt),
      cursor: state.cursor,
    }),
  };
  return {
    driver,
    state,
    calls,
    /** Without the releases, which a stop adds. */
    inputs: () => calls.filter(({ op }) => op !== 'releaseAll'),
    /** The person moves the mouse by `dx`, or only presses a key with 0. */
    person(dx = 0) {
      state.cursor = { x: state.cursor.x + dx, y: state.cursor.y };
      state.lastInput = clock.monotonic();
    },
  };
}

export const RETINA: Display = {
  id: '1',
  label: 'Built-in',
  primary: true,
  x: 0,
  y: 0,
  widthPx: 2880,
  heightPx: 1800,
  scale: 2,
};

/** Main and its driver process. */
export function fakeDesktop(clock: FakeClock, options: { platform?: string } = {}) {
  const input = fakeDriver(clock);
  const lost = new Set<Parameters<DesktopHost['onDriverLost']>[0]>();
  const changed = new Set<() => void>();
  const calls: { method: string; params: unknown }[] = [];
  const facts = {
    displays: [RETINA] as Display[],
    hotkey: true,
    known: true,
    support: 'native' as ReturnType<DesktopPlatform['support']>,
    permissions: { screen: 'granted', accessibility: 'granted' } as Awaited<
      ReturnType<DesktopPlatform['permissions']>
    >,
    /** Replaces an answer of main. */
    answer: undefined as ((method: string, params: unknown) => unknown) | undefined,
  };
  const host: DesktopHost = {
    async call(method, params) {
      calls.push({ method, params });
      const own = facts.answer?.(method, params);
      if (own !== undefined) return own as BridgeResult<typeof method>;
      const answers: Record<string, () => unknown> = {
        'os.idleTime': () => ({
          seconds: Math.floor((clock.monotonic() - input.state.lastInput) / 1_000),
        }),
        'computer.wasInjected': () => ({ injected: false }),
        'computer.displays': () => ({ displays: facts.displays }),
        'computer.capture': () => {
          const { size } = params as BridgeParams<'computer.capture'>;
          return { bitmap: new Uint8Array(size.widthPx * size.heightPx * 4), ...size };
        },
      };
      return (answers[method]?.() ?? { ok: true }) as BridgeResult<typeof method>;
    },
    driver: async () => input.driver,
    onDriverLost(listener) {
      lost.add(listener);
      return () => lost.delete(listener);
    },
    onDisplaysChanged(listener) {
      changed.add(listener);
      return () => changed.delete(listener);
    },
  };
  const platform: DesktopPlatform = {
    platform: options.platform ?? 'darwin',
    support: () => facts.support,
    backend: () => 'robotjs',
    known: () => facts.known,
    hotkeyRegistered: () => facts.hotkey,
    permissions: async () => facts.permissions,
    host,
  };
  return {
    ...input,
    platform,
    facts,
    bridge: calls,
    named: (method: string) => calls.filter((call) => call.method === method),
    loseDriver: (how: DriverEnd = 'died') => lost.forEach((listener) => listener(how)),
    changeDisplays: () => changed.forEach((listener) => listener()),
  };
}

/** A browser with one page for each run. */
export function fakeBrowser() {
  const facts = {
    page: true,
    url: 'https://page.test/',
    busy: false,
    /** The person of the page can make a picture wait. */
    before: (): Promise<void> | void => undefined,
  };
  const inUse: { contextId: string; id: string; inUse: boolean }[] = [];
  const closed: string[] = [];
  let shots = 0;
  let released = 0;
  const browser: SessionBrowser = {
    async acquire(_actor) {
      if (facts.busy) throw new KodaError('computer.busy');
      return {
        contextId: 'ctx_1',
        profileId: 'bpr_01J00000000000000000000000',
        headless: true,
        release: async () => void (released += 1),
      };
    },
    setInUse: (contextId, id, used) => void inUse.push({ contextId, id, inUse: used }),
    async capture() {
      await facts.before();
      shots += 1;
      return facts.page ? screen(1, 1) : null;
    },
    address: () => (facts.page ? facts.url : undefined),
    close: async (runId) => void closed.push(runId),
  };
  return { browser, facts, inUse, closed, shots: () => shots, released: () => released };
}

/** Pictures without a worker: the blob is a number. */
export function fakeFrames() {
  const saved: { id: string; blob: string; widthPx: number; heightPx: number }[] = [];
  const facts = { before: (): Promise<void> | void => undefined };
  const last = new Map<string, number>();
  const frames: Frames = {
    async save({ computerSessionId: id, frame, limits }) {
      await facts.before();
      const [w, h] = frame.format === 'bgra' ? [frame.widthPx, frame.heightPx] : [1, 1];
      const size = pictureSize(w, h, limits);
      const blob = `blb_${createHash('sha256').update(String(saved.length)).digest('hex')}`;
      saved.push({ id, blob, widthPx: w, heightPx: h });
      last.set(id, saved.length);
      return { stored: blob, forModel: new Uint8Array([saved.length]), ...size };
    },
    async previewOf(id) {
      const n = last.get(id);
      if (n === undefined) return null;
      return {
        jpeg: new Uint8Array([n]),
        at: new Date(n).toISOString(),
        widthPx: 640,
        heightPx: 400,
      };
    },
    preview: async () => null,
    thin: () => undefined,
    releaseExpired: () => 0,
    kept: () => true,
    forget: (id) => void last.delete(id),
    close: async () => undefined,
  };
  return { frames, saved, facts };
}

export interface BenchOptions {
  platform?: string;
  settings?: Partial<Record<keyof SessionDeps['settings'], number | boolean>>;
  approval?: StartApproval['ask'];
  /** This Core has no screen. */
  noDesktop?: boolean;
  runs?: Partial<SessionDeps['runs']>;
}

/** `migratedTestDb()` of the test. */
export interface BenchDb {
  db: Db;
  feed: ChangeFeed;
  clock: FakeClock;
  ids: IdGenerator;
  logger: Logger;
}

/**
 * The sessions on a real database with everything else fake. `seedRun` is `seedToolRun` of
 * `db/testing.ts`, which only a test may import.
 */
export function sessionBench<T extends BenchDb>(
  t: T,
  seedRun: (t: T) => { runId: string; sessionId: string; agentId: string },
  options: BenchOptions = {},
) {
  const desk = fakeDesktop(t.clock, options);
  const web = fakeBrowser();
  const pictures = fakeFrames();
  const taint = new Map<string, { kind: string; ref: string | null }[]>();
  const waits: { runId: string; waiting: string | null }[] = [];
  const held: string[] = [];
  const log: { type: string; payload: Record<string, unknown> }[] = [];
  const news: { name: string; payload: Record<string, unknown> }[] = [];
  const shown: { view: ComputerSessionView; started?: boolean; lastFrame?: string | undefined }[] =
    [];
  const settings: Record<string, number | boolean> = {
    desktopEnabled: true,
    desktopMaxMinutes: 30,
    desktopMaxActions: 300,
    typeDelayMs: 8,
    browserMaxMinutes: 60,
    takeOverMinutes: 30,
    ...options.settings,
  };
  const read = (name: string) => () => settings[name] as never;
  t.db.write(({ conn }) =>
    conn
      .prepare(
        `INSERT OR IGNORE INTO browser_profiles (id, kind, created_at)
         VALUES ('bpr_01J00000000000000000000000', 'shared', 0)`,
      )
      .run(),
  );
  const deps: SessionDeps = {
    db: t.db,
    feed: t.feed,
    clock: t.clock,
    ids: t.ids,
    logger: t.logger,
    frames: pictures.frames,
    browser: web.browser,
    ...(options.noDesktop ? {} : { desktop: desk.platform }),
    records: {
      log(_tx, _actor, type, _principal, payload) {
        log.push({ type, payload: COMPUTER_EVENT_PAYLOADS[type].parse(payload) });
      },
      publish(_tx, name, _principal, payload) {
        const parsed = parseEventPayload(name, payload);
        if (!parsed.success) throw new Error(`bad ${name}`);
        news.push({ name, payload: parsed.data as Record<string, unknown> });
      },
      show: (_tx, view, options = {}) => void shown.push({ view, ...options }),
    },
    runs: {
      setWaiting: (runId, waiting) => void waits.push({ runId, waiting }),
      holdExpired: (runId) => void held.push(runId),
      taintSources: (runId) => taint.get(runId) ?? [],
      markSeen(runId, ref) {
        const known = taint.get(runId) ?? [];
        if (!known.some((source) => source.ref === ref))
          taint.set(runId, [...known, { kind: 'computer', ref }]);
      },
      ...options.runs,
    },
    approval: { ask: options.approval ?? (async () => 'allowed') },
    settings: {
      desktopEnabled: read('desktopEnabled'),
      desktopMaxMinutes: read('desktopMaxMinutes'),
      desktopMaxActions: read('desktopMaxActions'),
      typeDelayMs: read('typeDelayMs'),
      browserMaxMinutes: read('browserMaxMinutes'),
      takeOverMinutes: read('takeOverMinutes'),
    },
    pictureFor: () => ({ limits: DEFAULT_LIMITS, modelFormat: 'png' }),
    agentName: () => 'Ada',
  };
  const sessions = createSessions(deps);
  const actor = (more: Partial<ComputerActor> = {}): ComputerActor => {
    const run = seedRun(t);
    const conversationId = t.db.conn
      .prepare('SELECT conversation_id FROM runs WHERE id = ?')
      .pluck()
      .get(run.runId) as string;
    return { ...run, conversationId, hostId: null, unattended: false, ...more };
  };
  return {
    clock: t.clock,
    deps,
    sessions,
    desk,
    web,
    pictures,
    settings,
    taint: (runId: string, kind: string, ref: string | null = null) =>
      void taint.set(runId, [...(taint.get(runId) ?? []), { kind, ref }]),
    waits,
    held,
    log,
    news,
    shown,
    actor,
    open: (kind: 'browser' | 'desktop', who: ComputerActor = actor(), signal?: AbortSignal) =>
      settleOnClock(
        t.clock,
        sessions.open({
          actor: who,
          kind,
          driver: kind === 'browser' ? 'playwright' : 'generic',
          signal: signal ?? new AbortController().signal,
        }),
      ),
    /** Drives the clock until the promise settles, by at most `maxMs`. */
    settle: <T>(work: Promise<T>, maxMs = 20_000) => settleOnClock(t.clock, work, { maxMs }),
  };
}
export type SessionBench = ReturnType<typeof sessionBench>;

/** The code of a rejection, or `ok`. */
export const codeOf = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'ok',
    (error: unknown) => (error instanceof KodaError ? error.code : String(error)),
  );
