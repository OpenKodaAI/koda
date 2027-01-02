import { KodaError, isKodaError, type CancelTimer } from '../../kernel';
import type { ExternalStart, ExternalKind, ExternalTurn, RuntimeHandle } from '../ports';
import type { AdapterDeps, PreparedBridge } from './ports';
import { Process, check } from './process';
import { Turn } from './turn';

export class Session {
  readonly handle: RuntimeHandle;
  private opening?: Promise<void> | undefined;
  externalId: string | null;
  process: Process | undefined;
  turn: Turn | undefined;
  last: Turn | undefined;
  idle: number | null = null;
  private timer: CancelTimer = () => {};
  private disposed = false;
  private pending = false;
  private closingTurn = Promise.resolve();
  private released = Promise.resolve();
  constructor(
    readonly start: ExternalStart,
    readonly kind: ExternalKind,
    private deps: AdapterDeps,
    private reserve: () => Promise<void>,
    private shot = false,
  ) {
    const identity = () => this.externalId;
    this.handle = Object.freeze({
      sessionId: start.sessionId,
      agentId: start.agentId,
      get externalId() {
        return identity();
      },
    });
    this.externalId = start.resumeExternalId ?? null;
  }
  private rest() {
    this.idle = this.deps.clock.now();
    this.timer = this.deps.clock.setTimer(this.deps.limits().idleProcessMinutes * 60000, () => {
      void this.evict().catch(() => {});
    });
  }
  async evict() {
    this.timer();
    this.idle = null;
    await this.process?.stop();
    await this.released;
  }
  async dispose() {
    this.disposed = true;
    this.turn?.cancel();
    try {
      await this.evict();
    } finally {
      await this.opening?.catch(() => {});
      await this.closingTurn;
    }
  }
  private launchStart(bridge?: PreparedBridge) {
    return (
      this.process?.start ?? {
        ...this.start,
        ...(this.externalId ? { resumeExternalId: this.externalId } : {}),
        ...(bridge ? { bridge: bridge.spec } : {}),
      }
    );
  }
  private async authorized(boot = false) {
    const base = await this.deps.launch(this.kind, this.start, boot);
    let bridge: PreparedBridge | undefined;
    try {
      if (this.disposed) throw new KodaError('runtime.killed');
      if (this.process && this.process.launch.revision !== base.revision)
        throw new KodaError('runtime.ack_stale');
      if (boot && !this.shot) bridge = await this.deps.prepareBridge?.(this.start, base);
      // A process that runs already has its helper. It stays until the process ends.
      const helper = this.process?.launch.helper;
      const launch = bridge?.launch ?? { ...base, ...(helper ? { helper } : {}) };
      const start = this.launchStart(bridge);
      if (this.disposed) throw new KodaError('runtime.killed');
      check(start, launch, this.kind, this.shot);
      return { start, launch, bridge };
    } catch (error) {
      base.releaseChild?.();
      await bridge?.close();
      throw error;
    }
  }
  open() {
    this.opening ??= this.boot().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }
  private async boot() {
    if (this.process) return;
    await this.released;
    await this.reserve();
    const { start, launch, bridge } = await this.authorized(true);
    const proc: Process = new Process(
      this.deps,
      this.kind,
      this.start,
      start,
      { ...launch },
      this.shot,
      () => (this.process === proc ? this.turn : undefined),
      (reason, error) => {
        if (this.process !== proc || !this.turn) return;
        proc.acknowledged();
        const turn = this.turn;
        this.turn = undefined;
        this.closingTurn = turn.finish(reason, error);
        if (!error && !this.disposed) this.rest();
      },
      (released) => {
        if (this.process === proc) {
          // A spontaneous exit clears the PID before its private files have drained.
          this.released = released;
          void released.catch(() => {});
          this.process = undefined;
          this.timer();
          this.idle = null;
        }
      },
      bridge,
    );
    this.process = proc;
    try {
      await proc.open();
      if (this.disposed || !proc.protocol || this.process !== proc)
        throw new KodaError('runtime.process_exited');
      this.externalId = proc.protocol.id;
      this.rest();
    } catch (e) {
      await proc.stop();
      this.process = undefined;
      throw isKodaError(e) ? e : new KodaError('runtime.protocol_error');
    }
  }
  interrupt() {
    if (!this.turn || this.turn.interrupted) return;
    this.turn.cancel();
    this.process?.interrupt();
  }
  async send(input: ExternalTurn) {
    if (this.turn || this.pending) throw new KodaError('agent.busy');
    this.pending = true;
    this.timer();
    this.idle = null;
    try {
      await this.closingTurn;
      await this.open();
      this.timer();
      this.idle = null;
      await this.authorized();
      const proc = this.process;
      if (!proc?.protocol || !proc.proc || input.signal.aborted)
        throw new KodaError('runtime.killed');
      this.turn = this.last = new Turn(
        this.deps,
        this.kind,
        this.start,
        input,
        proc.proc.pid,
        () => this.interrupt(),
        this.shot,
        proc.launch.reportsUsage,
      );
      await proc.protocol.send(input.message);
    } catch (e) {
      await this.evict();
      throw isKodaError(e) ? e : new KodaError('runtime.protocol_error');
    } finally {
      this.pending = false;
    }
  }
  async steer(input: ExternalTurn) {
    const { launch } = await this.authorized();
    if (!this.turn || this.turn.interrupted || !this.process?.protocol?.steer || !launch.steer)
      return 'queued' as const;
    await this.process.protocol.steer(input.message);
    return 'injected' as const;
  }
  async compact() {
    await this.authorized();
    const process = this.process;
    if (this.turn || this.pending || process?.compacting || !process?.protocol?.compact)
      return 'unsupported' as const;
    process.compacting = true;
    try {
      await process.protocol.compact();
    } catch (error) {
      process.compacting = false;
      throw error;
    }
    return 'started' as const;
  }
}
