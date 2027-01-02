import {
  CoreToMainMessageSchema,
  START_TIMEOUT_MS,
  STEP_TIMEOUT_MS,
  type Activity,
  type MainToCoreMethod,
  type MainToCoreMessage,
} from '@koda/contracts/host-bridge';
import type { KodaErrorData } from '@koda/contracts/errors';
import { BACKOFF_RESET_AFTER_MS, CrashHistory } from './crash-history';
import { answerCall, startPinging, type Pinger } from './liveness';
import { PortBroker } from './port-broker';
import {
  CORE_EXIT,
  FAILED_CODES,
  UNREADY_STOP_MS,
  type ClientTarget,
  type CoreChild,
  type SupervisorDeps,
  type SupervisorState,
} from './supervisor-ports';

export * from './supervisor-ports';

/** Ids of main → Core calls other than `ping` start here; pings count up from 1. */
const CALL_ID_BASE = 2 ** 40;

/** "Updating your data…" comes only for an update that takes this long. */
const UPDATING_AFTER_MS = 700;

/**
 * The supervisor state machine of L01 §4.1, free of Electron so it runs on a fake clock and a fake
 * Core. It owns the crash history, the start timer (restarted by `boot.progress`), ping/pong, the
 * backoff and safe mode, and hands every window a fresh port on each `ready` (§5.4).
 */
export class Supervisor<P> {
  state: SupervisorState = 'idle';
  coreEpoch = 0;
  activity: Activity | undefined;
  private child: CoreChild<P> | undefined;
  private readonly history: CrashHistory;
  private safe = false;
  private timers: (() => void)[] = [];
  private cancelStop: (() => void) | undefined;
  private updating: { shown: boolean; cancel(): void } | undefined;
  private pinger: Pinger | undefined;
  private relaunching = false;
  private stopping: { promise: Promise<void>; resolve: () => void } | undefined;
  private readonly broker: PortBroker<P>;
  /** Main → Core calls other than `ping`, by id (ids from `CALL_ID_BASE`, apart from pings). */
  private readonly calls = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (error: KodaErrorData) => void; cancel(): void }
  >();
  private nextCallId = CALL_ID_BASE;

  constructor(private readonly deps: SupervisorDeps<P>) {
    this.history = new CrashHistory(deps.clock);
    this.broker = new PortBroker(deps);
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  get serving(): boolean {
    return this.state === 'running' || this.state === 'safe-running';
  }

  /**
   * A bounded call on the private control channel. Fails
   * `core.unavailable` while no Core serves, `core.host_timeout` after the call's limit.
   */
  callCore(
    method: Exclude<MainToCoreMethod, 'ping'>,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    const child = this.child;
    if (!child || !this.serving) {
      return Promise.reject(new Error('core.unavailable'));
    }
    const id = this.nextCallId++;
    return new Promise((resolve, reject) => {
      const cancel = this.deps.clock.setTimer(timeoutMs, () => {
        this.calls.delete(id);
        reject(new Error('core.host_timeout'));
      });
      this.calls.set(id, {
        resolve,
        reject: (error) => reject(new Error(error.code)),
        cancel,
      });
      child.post({ type: 'call', id, method, params } as MainToCoreMessage);
    });
  }

  start(): void {
    if (['stopping', 'stopped'].includes(this.state) || this.child) return;
    this.clearTimers();
    this.coreEpoch += 1;
    this.state = this.safe ? 'safe-starting' : 'starting';
    const child = this.deps.spawn(
      { coreEpoch: this.coreEpoch, safeMode: this.safe },
      {
        message: (raw) => this.onMessage(child, raw),
        exit: (code) => this.onExit(child, code),
      },
    );
    this.child = child;
    this.armStartTimer();
  }

  /** `failed` → "Restart": history cleared, normal mode. */
  restart(): void {
    if (this.state !== 'failed') return;
    this.history.clear();
    this.safe = false;
    this.start();
  }

  /** `blocked` → "Retry". */
  retry(): void {
    if (this.state === 'blocked') this.start();
  }

  /** A window asked for a port (every load); answered now or on the next `ready`, never before. */
  requestPort(target: ClientTarget<P>): void {
    this.broker.request(target, this.serving ? this.child : undefined, this.coreEpoch);
  }

  clientForWindow(id: number): string | undefined {
    return this.serving ? this.broker.clientForWindow(id) : undefined;
  }

  forget(id: number): void {
    this.broker.forget(id, this.child);
  }

  /**
   * OS power and session events (L01 §5.6), presence and clicks (L25 §5.9), for a Core that is
   * serving; dropped otherwise.
   */
  notify(
    message: Extract<
      MainToCoreMessage,
      {
        type:
          | 'suspend'
          | 'resume'
          | 'screen.locked'
          | 'screen.unlocked'
          | 'network.changed'
          | 'presence'
          | 'notify.clicked'
          | 'shortcut.fired'
          | 'tray.action'
          | 'computer.displaysChanged'
          | 'computerDriver.port'
          | 'os.permissionsChanged'
          | 'update.state';
      }
    >,
    transfer?: P[],
  ): void {
    if (this.serving) this.child?.post(message, transfer);
  }

  /**
   * Ends the Core and starts it once more, in normal mode (L29 §5.5). A quit that comes in between
   * wins.
   */
  async relaunch(): Promise<void> {
    if (this.stopping) return;
    this.relaunching = true;
    await this.stop('restart');
    if (!this.relaunching) return;
    this.relaunching = false;
    this.stopping = undefined;
    this.history.clear();
    this.safe = false;
    this.state = 'idle';
    this.start();
  }

  /** Quit, update or OS shutdown, from any state. Never restarts afterwards. */
  stop(
    reason: 'quit' | 'update' | 'restart' | 'os-shutdown' = 'quit',
    deadlineMs = 15_000,
  ): Promise<void> {
    if (reason !== 'restart') this.relaunching = false;
    if (this.stopping) return this.stopping.promise;
    let resolve = (): void => undefined;
    const promise = new Promise<void>((r) => (resolve = r));
    this.stopping = { promise, resolve };
    const ready = this.serving;
    this.clearTimers();
    const child = this.child;
    if (!child) {
      this.state = 'stopped';
      resolve();
      return promise;
    }
    this.state = 'stopping';
    child.post({ type: 'prepareShutdown', reason, deadlineMs });
    this.cancelStop = this.deps.clock.setTimer(ready ? deadlineMs : UNREADY_STOP_MS, () => {
      this.deps.log('core did not stop in time; killing it');
      child.kill();
    });
    return promise;
  }

  private onMessage(child: CoreChild<P>, raw: unknown): void {
    if (child !== this.child) return;
    const parsed = CoreToMainMessageSchema.safeParse(raw);
    if (!parsed.success) return this.deps.log('ignored malformed core message');
    const message = parsed.data;
    switch (message.type) {
      case 'boot.progress':
        if (this.state !== 'starting' && this.state !== 'safe-starting') return;
        this.armStartTimer(message.step < message.of ? STEP_TIMEOUT_MS : START_TIMEOUT_MS);
        this.showUpdating();
        return;
      case 'ready':
        return this.onReady(child);
      case 'fatal':
        return this.onFatal(message.error);
      case 'activity':
        return this.setActivity(message.activity);
      case 'reply': {
        const pending = this.calls.get(message.id);
        if (!pending) {
          // Every other reply answers a `ping`: a pong.
          this.pinger?.pong();
          return;
        }
        this.calls.delete(message.id);
        pending.cancel();
        if (message.ok) pending.resolve(message.result);
        else pending.reject(message.error);
        return;
      }
      case 'call':
        void answerCall(child, message, this.deps.handleCall);
        return;
    }
  }

  private onReady(child: CoreChild<P>): void {
    if (this.state !== 'starting' && this.state !== 'safe-starting') return;
    this.clearTimers();
    this.hideUpdating();
    this.state = this.state === 'starting' ? 'running' : 'safe-running';
    this.deps.log(`core ready epoch=${this.coreEpoch}${this.safe ? ' (safe mode)' : ''}`);
    if (!this.safe) {
      this.timers.push(
        this.deps.clock.setTimer(BACKOFF_RESET_AFTER_MS, () => this.history.resetBackoff()),
      );
    }
    this.pinger = startPinging({ clock: this.deps.clock, child, log: this.deps.log });
    this.broker.handAll(child, this.coreEpoch);
    if (this.deps.onSystemPort) {
      const { core, client } = this.deps.channel();
      const clientId = `system-${this.coreEpoch}`;
      child.post({ type: 'attachClient', clientId, windowId: null, principal: 'system' }, [core]);
      this.deps.onSystemPort(client);
    }
  }

  private onFatal(error: KodaErrorData): void {
    this.deps.log(`core fatal: ${error.code}`);
    if (this.state !== 'starting' && this.state !== 'safe-starting') return;
    if (error.code === 'core.datadir_locked') {
      this.enter('blocked');
      const params = error.message.params ?? {};
      this.deps.ui.blocked({
        pid: Number(params['pid'] ?? -1),
        kind: String(params['kind'] ?? ''),
      });
    } else if (FAILED_CODES.has(error.code)) {
      this.enter('failed');
      this.deps.ui.failed(error);
    }
  }

  private setActivity(activity: Activity | undefined): void {
    this.activity = activity;
    this.deps.onActivity?.(activity);
  }

  private onExit(child: CoreChild<P>, code: number | null): void {
    if (child !== this.child) return;
    this.child = undefined;
    // Before anything else: the driver of a live desktop session may hold a key.
    const released = this.deps.onGone?.();
    const again = () => {
      if (released) void released.finally(() => this.start());
      else this.start();
    };
    this.setActivity(undefined);
    for (const pending of this.calls.values()) {
      pending.cancel();
      pending.reject({ code: 'core.unavailable' } as KodaErrorData);
    }
    this.calls.clear();
    this.clearTimers();
    this.hideUpdating();
    this.deps.onSystemPort?.(undefined);
    const state = this.state;
    if (state === 'stopping') {
      this.cancelStop?.();
      this.state = 'stopped';
      this.stopping?.resolve();
      return;
    }
    if (state === 'failed' || state === 'blocked' || state === 'stopped') return;
    if (this.deps.once) {
      this.enter('failed');
      return this.deps.ui.failed(undefined);
    }
    if (code === CORE_EXIT.restartNormally && this.serving) {
      // `system.leaveSafeMode` (or a Core-initiated restart): start normally, history cleared.
      this.history.clear();
      this.safe = false;
      return again();
    }
    if (code === CORE_EXIT.wentBack && this.deps.onWentBack) {
      this.enter('failed');
      return this.deps.onWentBack();
    }
    this.deps.onCrash?.({ code, state });
    if (code === CORE_EXIT.usage && (state === 'starting' || state === 'safe-starting')) {
      this.enter('failed');
      return this.deps.ui.failed(undefined);
    }
    this.deps.log(`core exited (code ${String(code)}) in ${state}`);
    if (this.safe) {
      if (this.history.safeCrash()) {
        this.enter('failed');
        return this.deps.ui.failed(undefined);
      }
      if (state === 'safe-running') return again();
    }
    const delay = this.history.crash();
    this.state = 'backoff';
    this.timers.push(
      this.deps.clock.setTimer(delay, () => {
        if (this.history.isLooping()) this.safe = true;
        again();
      }),
    );
  }

  private enter(state: 'failed' | 'blocked'): void {
    this.clearTimers();
    this.hideUpdating();
    this.state = state;
  }

  private armStartTimer(limit = START_TIMEOUT_MS): void {
    this.clearTimers();
    const child = this.child;
    this.timers.push(
      this.deps.clock.setTimer(limit, () => {
        this.deps.log(`core sent neither ready nor boot.progress in ${limit} ms`);
        child?.kill();
      }),
    );
  }

  /** A first start and most updates are over before a person could read the window. */
  private showUpdating(): void {
    this.updating ??= {
      shown: false,
      cancel: this.deps.clock.setTimer(UPDATING_AFTER_MS, () => {
        if (this.updating) this.updating.shown = true;
        this.deps.ui.updating(true);
      }),
    };
  }

  private hideUpdating(): void {
    const { updating } = this;
    if (!updating) return;
    this.updating = undefined;
    updating.cancel();
    if (updating.shown) this.deps.ui.updating(false);
  }

  private clearTimers(): void {
    for (const cancel of this.timers) cancel();
    this.timers = [];
    this.pinger?.cancel();
    this.pinger = undefined;
  }
}
