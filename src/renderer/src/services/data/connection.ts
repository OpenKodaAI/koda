import type { Hello } from '@koda/contracts/rpc';
import { Emitter, type Timers } from '../transport/types';

/** L30 §4.1 connection states (one machine per window). `locked` is the PWA's (M10). */
export type ConnectionState =
  'connecting' | 'ready' | 'reconnecting' | 'incompatible' | 'unpaired' | 'locked';

export interface ConnectionView {
  state: ConnectionState;
  coreEpoch: number | undefined;
  dataEpoch: string | undefined;
  instanceId: string | undefined;
  safeMode: boolean;
  /** Who this window is for the Core. Undefined until the first hello. */
  principal?: Hello['principal'];
  /** Procedure paths the Core serves; `null` until the first hello. */
  capabilities: ReadonlySet<string> | null;
  /** Time of the last frame or reply received (ms). */
  lastSeenAt: number | null;
  /** Since when the state holds (ms), for the 1 s banner delay. */
  since: number;
  /**
   * What the person has to sign (L24 §5.9). It stays while the connection is away: a phone without a
   * network is still locked (R4918).
   */
  question?: LockQuestion;
}

export interface LockQuestion {
  challengeId: string;
  challenge: string;
}

/** What a hello after a drop means for the data held (L30 §5.5 step 1). */
export type HelloOutcome = 'same' | 'changed';

/** `<path>@<since>` → `<path>` (L01 §5.9 capability strings). */
export function capabilityPaths(capabilities: readonly string[]): Set<string> {
  return new Set(capabilities.map((entry) => entry.split('@')[0] ?? entry));
}

/** Same `0.<minor>` before 1.0, same major after (L01 §5.9). */
export function contractCompatible(core: string, client: string): boolean {
  const [cMajor, cMinor] = core.split('.');
  const [kMajor, kMinor] = client.split('.');
  if (cMajor !== kMajor) return false;
  return cMajor !== '0' || cMinor === kMinor;
}

/**
 * The connection machine's state and the waits other parts need: commands wait up to 5 s for
 * `ready` (L30 §4.2), `unconfirmed` commands wait for the next hello.
 */
export class Connection {
  private view: ConnectionView;
  private readonly changes = new Emitter<ConnectionView>();
  private readonly hellos = new Emitter<HelloOutcome>();

  constructor(private readonly timers: Timers) {
    this.view = {
      state: 'connecting',
      coreEpoch: undefined,
      dataEpoch: undefined,
      instanceId: undefined,
      safeMode: false,
      capabilities: null,
      lastSeenAt: null,
      since: timers.now(),
    };
  }

  get current(): ConnectionView {
    return this.view;
  }

  isReady(): boolean {
    return this.view.state === 'ready';
  }

  onChange(listener: (view: ConnectionView) => void): () => void {
    return this.changes.on(listener);
  }

  setState(state: ConnectionState): void {
    if (this.view.state === state) return;
    this.update({ state, since: this.timers.now() });
  }

  /** The Core wants to see the person again before it takes a command of this phone. */
  lock(question: LockQuestion): void {
    if (this.view.state !== 'ready' && this.view.state !== 'locked') return;
    this.update({ state: 'locked', since: this.timers.now(), question });
  }

  unlock(): void {
    const { question, ...view } = this.view;
    if (!question) return;
    const opens = view.state === 'locked';
    this.view = opens ? { ...view, state: 'ready', since: this.timers.now() } : view;
    this.changes.emit(this.view);
  }

  update(patch: Partial<ConnectionView>): void {
    this.view = { ...this.view, ...patch };
    this.changes.emit(this.view);
  }

  /** Records a hello (or the hello inside `system.boot`). */
  applyHello(hello: Hello, coreEpoch: number | undefined): void {
    this.update({
      coreEpoch: coreEpoch ?? hello.coreEpoch,
      dataEpoch: hello.dataEpoch,
      instanceId: hello.instanceId,
      safeMode: hello.safeMode,
      principal: hello.principal,
      capabilities: capabilityPaths(hello.capabilities),
      lastSeenAt: this.timers.now(),
    });
  }

  /** Without an event: it happens with each frame. A change of the state brings it along. */
  seen(): void {
    this.view = { ...this.view, lastSeenAt: this.timers.now() };
  }

  /** Whether the procedure is served; unknown (before the first hello) counts as served. */
  serves(path: string): boolean {
    return this.view.capabilities === null || this.view.capabilities.has(path);
  }

  announceHello(outcome: HelloOutcome): void {
    this.hellos.emit(outcome);
  }

  /** Resolves on the next hello after a drop. */
  nextHello(): Promise<HelloOutcome> {
    return new Promise((resolve) => {
      const stop = this.hellos.on((outcome) => {
        stop();
        resolve(outcome);
      });
    });
  }

  /** Resolves `true` once `ready`, or `false` after `ms`. */
  waitReady(ms: number): Promise<boolean> {
    return this.waitFor('ready', ms);
  }

  waitFor(state: ConnectionState, ms: number): Promise<boolean> {
    if (this.view.state === state) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(() => {
        stop();
        resolve(false);
      }, ms);
      const stop = this.onChange((view) => {
        if (view.state !== state) return;
        stop();
        this.timers.clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /** Resolves once `ready` (no deadline). */
  whenReady(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.isReady()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const abort = () => {
        stop();
        reject(signal?.reason);
      };
      const stop = this.onChange((view) => {
        if (view.state !== 'ready') return;
        signal?.removeEventListener('abort', abort);
        stop();
        resolve();
      });
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
}
