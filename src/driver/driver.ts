import type * as z from 'zod';
import {
  DriverRequestSchema,
  MainToDriverSchema,
  type DriverActivity,
  type DriverOpenedSchema,
  type DriverReply,
  type DriverRequest,
  type DriverToMain,
  type InputBackend,
} from '@koda/contracts/computer-driver';
import { createActions } from './actions';
import { DriverRefusal, type Device } from './device';
import { Journal } from './journal';
import { OwnWindows } from './own-windows';

/** One side of the port to the Core. */
export interface CorePort {
  post(reply: DriverReply): void;
}

/** A device, and what a portal gives with it. */
export type Opened = z.infer<typeof DriverOpenedSchema> & { device: Device };

export interface DriverDeps {
  /**
   * Opens a backend. Rejects with a `DriverRefusal` when this system has none. Null: the person
   * was asked and said no.
   */
  open(backend: InputBackend, restoreToken?: string): Promise<Opened | null>;
  /**
   * Wayland. A device lives as long as the process that opened it, so a fresh one has nothing to
   * let go, and nothing here may open the X server beside it. `works` answers the self-test.
   */
  wayland?: { works(): Promise<boolean> };
  now(): number;
  /** Nobody sets this one. The journal measures with it. */
  monotonic(): number;
  platform: string;
  wait(ms: number): Promise<void>;
  yield(): Promise<void>;
  toMain(message: DriverToMain): void;
}

export interface Driver {
  /** Everything main sends, but `attach`. */
  fromMain(message: unknown): void;
  /** Requests of the Core, in their order. */
  fromCore(message: unknown, port: CorePort): void;
  /** The Core has gone. Nothing stays pressed. */
  coreGone(): void;
}

/** The self-test moves by this and back, because a move by nothing shows nothing (R4543). */
const TEST_STEP = 1;
const TEST_TRIES = 20;
const TEST_MS = 10;

/** What presses a button or turns the wheel, so that a click of Koda can come from it (L23 §5.7). */
const BUTTON_OPS: ReadonlySet<DriverRequest['op']> = new Set([
  'click',
  'down',
  'up',
  'drag',
  'scroll',
]);

/** The process that moves the pointer and presses the keys, free of Electron (L23 §5.4). */
export function createDriver(deps: DriverDeps): Driver {
  const journal = new Journal(deps);
  const windows = new OwnWindows();
  let backend: InputBackend = 'robotjs';
  let device: Promise<Opened | null> | undefined;
  let actions: ReturnType<typeof createActions> | undefined;
  /** Grows with each stop. A request of an older time ends at its next event. */
  let time = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const opened = (restoreToken?: string): Promise<Opened | null> => {
    device ??= deps.open(backend, restoreToken).then(
      (ready) => {
        if (ready) actions = createActions({ ...deps, device: ready.device, journal, windows });
        else device = undefined;
        return ready;
      },
      (error: unknown) => {
        // A portal can be there the next time.
        device = undefined;
        throw error;
      },
    );
    return device;
  };

  async function releaseAll(): Promise<void> {
    time += 1;
    if (deps.wayland && !device) return;
    const ready = (await opened())?.device;
    if (!ready) return;
    const took = journal.sent('button');
    try {
      ready.releaseAll();
      await ready.settled?.();
    } finally {
      took();
    }
    actions?.forget();
  }

  async function answer(request: DriverRequest, received: number): Promise<unknown> {
    if (request.op === 'open') {
      if (device && request.backend !== backend) device = undefined;
      backend = request.backend;
      const ready = await opened(request.restoreToken);
      if (!ready) return {};
      const { restoreToken, stream } = ready;
      // The next session needs it once, and this process never again.
      delete ready.restoreToken;
      return { ...(restoreToken ? { restoreToken } : {}), ...(stream ? { stream } : {}) };
    }
    if (request.op === 'releaseAll') return releaseAll();
    if (!device) throw new DriverRefusal('computer.driver_failed');
    const ready = (await device)?.device;
    if (!ready) throw new DriverRefusal('computer.driver_failed');
    if (request.op === 'cursor') return ready.position();
    if (request.op === 'activity') {
      const activity: DriverActivity = {
        lastInjectedAt: journal.lastInjectedAt,
        cursor: ready.position(),
      };
      return activity;
    }
    if (received !== time) throw new DriverRefusal('computer.driver_failed');
    const took = ready.settled && journal.sent(BUTTON_OPS.has(request.op) ? 'button' : 'other');
    try {
      await actions?.run(request, () => received !== time);
    } finally {
      try {
        await ready.settled?.();
      } finally {
        took?.();
      }
    }
  }

  async function selfTest(): Promise<boolean> {
    if (deps.wayland) return deps.wayland.works();
    const ready = (await opened())?.device;
    const start = ready?.position();
    if (!ready || !start) return false;
    for (const step of [TEST_STEP, -TEST_STEP]) {
      journal.record('other');
      ready.move({ x: start.x + step, y: start.y });
      for (let i = 0; i < TEST_TRIES; i += 1) {
        const now = ready.position();
        if (now && (now.x !== start.x || now.y !== start.y)) {
          journal.record('other');
          ready.move(start);
          return true;
        }
        await deps.wait(TEST_MS);
      }
    }
    return false;
  }

  return {
    fromMain(raw) {
      const parsed = MainToDriverSchema.safeParse(raw);
      if (!parsed.success) return;
      const message = parsed.data;
      switch (message.type) {
        case 'attach':
          return;
        case 'computer.windows':
          return windows.update(message);
        case 'releaseAll':
          void releaseAll()
            .catch(() => undefined)
            .then(() => deps.toMain({ type: 'released' }));
          return;
        case 'wasInjected':
          return deps.toMain({
            type: 'wasInjected',
            id: message.id,
            injected: journal.injectedAt(message.at),
          });
        case 'selfTest':
          void selfTest()
            // Only a refusal is a no. After another error nobody knows, so main gets no answer (R5203).
            .catch((error: unknown) => (error instanceof DriverRefusal ? false : undefined))
            .then((ok) => {
              if (ok !== undefined) deps.toMain({ type: 'selfTest', id: message.id, ok });
            });
          return;
      }
    },
    fromCore(raw, port) {
      const parsed = DriverRequestSchema.safeParse(raw);
      // Without an id there is nobody to answer. The caller has a limit of its own.
      if (!parsed.success) {
        const id: unknown = (raw as { id?: unknown } | null)?.id;
        if (typeof id === 'number' && Number.isInteger(id) && id > 0)
          port.post({ id, ok: false, code: 'computer.driver_failed' });
        return;
      }
      const request = parsed.data;
      const received = time;
      const run = () =>
        answer(request, received).then(
          (value) => port.post({ id: request.id, ok: true, value: value ?? null }),
          (error: unknown) =>
            port.post({
              id: request.id,
              ok: false,
              // The text of another error can hold what was typed, so only a code leaves.
              code: error instanceof DriverRefusal ? error.code : 'computer.driver_failed',
            }),
        );
      // A release does not wait behind a long text.
      if (request.op === 'releaseAll') void run();
      else queue = queue.then(run, run);
    },
    coreGone() {
      time += 1;
      if (device) void releaseAll().catch(() => undefined);
    },
  };
}
