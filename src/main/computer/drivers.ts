import {
  DriverToMainSchema,
  INJECTION_WINDOW_MS,
  type DriverToMain,
  type MainToDriver,
} from '@koda/contracts/computer-driver';
import { KodaError } from '@koda/contracts/errors';
import type { MainClock } from '../crash-history';
import type { WindowFacts } from './own-windows';

/** A started driver process. `P` is a transferable port. */
export interface DriverProcess<P> {
  post(message: MainToDriver, ports?: P[]): void;
  /** At once, also while the process hangs inside a call of the system. */
  kill(): void;
}
export interface DriverEvents {
  message(raw: unknown): void;
  exit(): void;
}

export interface DriversDeps<P> {
  clock: MainClock;
  fork(events: DriverEvents): DriverProcess<P>;
  channel(): { core: P; driver: P };
  /** The port of a driver goes to the Core that runs. */
  toCore(message: { type: 'computerDriver.port'; driverEpoch: number }, port: P): void;
  windows(): WindowFacts;
  log(message: string): void;
}

/** `computer.wasInjected` has two seconds in all. */
const ANSWER_MS = 1_000;
const SELF_TEST_MS = 5_000;
/** A fresh process starts in some 60 ms. */
const RELEASE_MS = 2_000;
/** The driver of a session that ended lets go by itself first. */
const RETIRE_MS = 500;
/** Lives of drivers kept for `wasInjected`. A click is asked about within seconds. */
const MAX_LIVES = 32;

/** One moment on the clock of the day, which someone can set, and on the one that nobody sets. */
interface Moment {
  wall: number;
  mono: number;
}

type Answer = Extract<DriverToMain, { id: number }>;

interface Running<P> {
  epoch: number;
  process: DriverProcess<P>;
  startedAt: Moment;
  /** The Core has its port. */
  attached: boolean;
  released: Set<(ok: boolean) => void>;
  asked: Map<number, (answer: Answer | null) => void>;
}

/**
 * The computer driver as main sees it (L23 §5.4, §5.7): at most one process, started on request,
 * killed to stop. A process that was killed cannot let its keys go, so a fresh one does.
 */
export class Drivers<P> {
  private running: Running<P> | undefined;
  private epoch = 0;
  private nextId = 1;
  private lives: { from: Moment; to: Moment }[] = [];
  private releasing: Promise<void> | undefined;
  private retiring: Promise<void> | undefined;

  constructor(private readonly deps: DriversDeps<P>) {}

  get active(): boolean {
    return this.running !== undefined;
  }

  /** Starts a driver for the Core, or keeps the one it has. */
  async start(): Promise<number> {
    await this.settled();
    const driver = this.running ?? this.launch();
    if (!driver.attached) {
      const { core, driver: port } = this.deps.channel();
      driver.attached = true;
      driver.process.post({ type: 'attach' }, [port]);
      this.deps.toCore({ type: 'computerDriver.port', driverEpoch: driver.epoch }, core);
    }
    return driver.epoch;
  }

  /** Steps 1 and 2 of the stop (L23 §5.7). The process is dead when this returns. */
  stop(): Promise<void> {
    const driver = this.running;
    if (!driver) return this.releasing ?? Promise.resolve();
    this.end(driver);
    return this.release();
  }

  /** The session ended by itself: its driver lets go and leaves. */
  retire(): Promise<void> {
    this.retiring ??= this.letGo().finally(() => {
      this.retiring = undefined;
    });
    return this.retiring;
  }

  /** A driver on its way out serves nobody any more. The next one waits for its end (R5299). */
  private async settled(): Promise<void> {
    await this.retiring;
    await this.releasing;
  }

  private async letGo(): Promise<void> {
    const driver = this.running;
    if (!driver) return;
    const released = await this.releasedBy(driver, RETIRE_MS);
    if (this.running !== driver) return;
    this.end(driver);
    if (!released) await this.release();
  }

  windowsChanged(): void {
    this.running?.process.post(this.facts());
  }

  /**
   * Whether a click at `at` came from the driver. Nobody can ask a process that is gone or hangs,
   * so a time in its life counts as injected: the person clicks once more (R4542).
   */
  async wasInjected(at: number): Promise<boolean> {
    const driver = this.running;
    const now = this.moment();
    // The page tells the time of the day. The clock can be set before or after the click, so the
    // click counts when one of the two clocks says so (R5204).
    const click: Moment = { wall: at, mono: now.mono - (now.wall - at) };
    const after = ({ wall, mono }: Moment) =>
      click.wall >= wall - INJECTION_WINDOW_MS || click.mono >= mono - INJECTION_WINDOW_MS;
    if (driver && after(driver.startedAt)) {
      const answer = await this.ask(driver, { type: 'wasInjected', at }, ANSWER_MS);
      if (answer?.type !== 'wasInjected' || answer.injected) return true;
    }
    return this.lives.some(({ from, to }) => {
      const length = to.mono - from.mono;
      const during = (time: number, start: number) =>
        time >= start - INJECTION_WINDOW_MS && time <= start + length + INJECTION_WINDOW_MS;
      return (
        during(click.mono, from.mono) ||
        during(click.wall, from.wall) ||
        during(click.wall, to.wall - length)
      );
    });
  }

  private moment(): Moment {
    return { wall: this.deps.clock.now(), mono: this.deps.clock.monotonic() };
  }

  /** Whether an event arrives. Without a session the process lives for this question only. */
  async selfTest(): Promise<boolean | null> {
    await this.settled();
    const driver = this.running ?? this.launch();
    const answer = await this.ask(driver, { type: 'selfTest' }, SELF_TEST_MS);
    if (this.running === driver && !driver.attached) this.end(driver);
    return answer?.type === 'selfTest' ? answer.ok : null;
  }

  private facts(): MainToDriver {
    return { type: 'computer.windows', ...this.deps.windows() };
  }

  private launch(): Running<P> {
    this.epoch += 1;
    const driver: Running<P> = {
      epoch: this.epoch,
      process: this.fork({
        message: (raw) => this.onMessage(driver, raw),
        exit: () => this.onExit(driver),
      }),
      startedAt: this.moment(),
      attached: false,
      released: new Set(),
      asked: new Map(),
    };
    this.running = driver;
    // Before anything else: without it the driver touches nothing.
    driver.process.post(this.facts());
    return driver;
  }

  private fork(events: DriverEvents): DriverProcess<P> {
    try {
      return this.deps.fork(events);
    } catch {
      throw new KodaError('computer.driver_failed');
    }
  }

  /** Kills it and forgets it. Its exit is no surprise any more. */
  private end(driver: Running<P>): void {
    driver.process.kill();
    if (this.running === driver) this.running = undefined;
    this.lives.push({ from: driver.startedAt, to: this.moment() });
    if (this.lives.length > MAX_LIVES) this.lives.shift();
    for (const settle of driver.asked.values()) settle(null);
    for (const settle of driver.released) settle(false);
    driver.asked.clear();
    driver.released.clear();
  }

  private onExit(driver: Running<P>): void {
    if (this.running !== driver) return;
    this.deps.log('the computer driver ended by itself');
    this.end(driver);
    // What it held down stays down otherwise.
    void this.release();
  }

  private release(): Promise<void> {
    this.releasing ??= (async () => {
      if ((await this.releaseOnce()) || (await this.releaseOnce())) return;
      this.deps.log('the computer driver could not let the keys go');
    })().finally(() => {
      this.releasing = undefined;
    });
    return this.releasing;
  }

  private async releaseOnce(): Promise<boolean> {
    try {
      const driver = this.launch();
      const released = await this.releasedBy(driver, RELEASE_MS);
      if (this.running === driver) this.end(driver);
      return released;
    } catch {
      return false;
    }
  }

  private releasedBy(driver: Running<P>, limitMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const settle = (ok: boolean) => {
        cancel();
        driver.released.delete(settle);
        resolve(ok);
      };
      const cancel = this.deps.clock.setTimer(limitMs, () => settle(false));
      driver.released.add(settle);
      driver.process.post({ type: 'releaseAll' });
    });
  }

  private ask(
    driver: Running<P>,
    question: { type: 'wasInjected'; at: number } | { type: 'selfTest' },
    limitMs: number,
  ): Promise<Answer | null> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const settle = (answer: Answer | null) => {
        cancel();
        driver.asked.delete(id);
        resolve(answer);
      };
      const cancel = this.deps.clock.setTimer(limitMs, () => settle(null));
      driver.asked.set(id, settle);
      driver.process.post({ ...question, id });
    });
  }

  private onMessage(driver: Running<P>, raw: unknown): void {
    const parsed = DriverToMainSchema.safeParse(raw);
    if (!parsed.success) return this.deps.log('ignored a malformed driver message');
    const message = parsed.data;
    if (message.type === 'released') for (const settle of [...driver.released]) settle(true);
    else driver.asked.get(message.id)?.(message);
  }
}
