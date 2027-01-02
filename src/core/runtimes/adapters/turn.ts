import { RuntimeEventSchema, type RuntimeEvent } from '@koda/contracts/entities/runtime';
import { KodaError, type CancelTimer } from '../../kernel';
import type { ExternalKind, ExternalStart, ExternalTurn } from '../ports';
import type { AdapterDeps } from './ports';
import type { Stop } from './protocol';
import { usage } from './usage';

/** Questions of one turn that are open at a time. A CLI and its helpers run tools side by side. */
const MAX_CALLBACKS = 128;
const MINUTE = 60_000;

export class Turn {
  private queue: RuntimeEvent[] = [];
  private bytes = 0;
  private wake?: () => void;
  private closed = false;
  private seq = 0;
  private cleanup: CancelTimer;
  private abort = new AbortController();
  private callbacks = 0;
  private marks = Promise.resolve();
  private deadline: CancelTimer = () => {};
  private consumed = false;
  private release: (() => Promise<void>) | undefined;
  constructor(
    private deps: AdapterDeps,
    private kind: ExternalKind,
    private start: ExternalStart,
    readonly turn: ExternalTurn,
    private pid: number,
    interrupt: () => void,
    private shot: boolean,
    reportsUsage = false,
  ) {
    this.release = shot ? undefined : deps.enterTurn?.(start, turn, pid, this.abort.signal);
    if (!reportsUsage) this.cap(deps.limits().turnCapMinutes, interrupt);
    turn.signal.addEventListener('abort', interrupt, { once: true });
    this.cleanup = () => {
      turn.signal.removeEventListener('abort', interrupt);
      this.deadline();
    };
    this.push({
      type: 'turn.started',
      model: start.model.slug,
      effort: start.model.effort,
      turnId: turn.turnId,
    });
  }
  /** Counts the minutes that the CLI worked, and not those that it waited for the person (R5853). */
  private cap(minutes: number, interrupt: () => void) {
    this.deadline = this.deps.clock.setTimer(MINUTE, () => {
      const left = this.callbacks || this.deps.waiting?.(this.turn) ? minutes : minutes - 1;
      if (left > 0) this.cap(left, interrupt);
      else interrupt();
    });
  }
  get interrupted() {
    return this.abort.signal.aborted;
  }
  cancel() {
    this.abort.abort();
  }
  async callback(
    id: string,
    tool: string,
    input: unknown,
    permission: boolean,
    withdrawn?: AbortSignal,
  ) {
    if (this.interrupted || this.shot || this.callbacks >= MAX_CALLBACKS) return false;
    const request = { pid: this.pid, callId: id, tool, input };
    const signal = withdrawn ? AbortSignal.any([this.abort.signal, withdrawn]) : this.abort.signal;
    if (signal.aborted) return false;
    const callback = permission ? this.deps.permission : this.deps.clientTool;
    this.callbacks++;
    let stop = () => {};
    const cancelled = new Promise<false>((resolve) => {
      const deny = () => resolve(false);
      signal.addEventListener('abort', deny, { once: true });
      stop = () => signal.removeEventListener('abort', deny);
    });
    try {
      const result = await Promise.race([
        cancelled,
        callback(this.start, this.turn, request, signal),
      ]);
      return signal.aborted ? false : result;
    } catch {
      return false;
    } finally {
      stop();
      this.callbacks--;
    }
  }
  private push(event: RuntimeEvent) {
    this.queue.push(RuntimeEventSchema.parse(event));
    this.wake?.();
  }
  emit(event: RuntimeEvent) {
    if (this.closed || this.interrupted) return;
    if (
      this.shot &&
      (event.type.startsWith('tool.') ||
        event.type === 'input.requested' ||
        event.type === 'file.changed')
    )
      throw new KodaError('runtime.blocked_by_policy');
    if (event.type === 'tool.requested')
      event.riskClasses = this.deps.riskClasses(
        this.kind,
        event.tool,
        event.input,
        this.start,
        this.turn,
      );
    if (event.type === 'tool.finished') {
      this.marks = this.marks.then(() =>
        event.status === 'ok'
          ? this.deps.finished(this.start, this.turn, event.callId)
          : this.deps.finished(this.start, this.turn, event.callId, event.status, event.message),
      );
      void this.marks.catch(() => this.cancel());
    }
    this.bytes += Buffer.byteLength(JSON.stringify(event));
    if (this.bytes > 16 * 1024 * 1024 || this.queue.length >= 4096)
      throw new KodaError('runtime.protocol_error');
    this.push(event);
  }
  report(raw: unknown) {
    const reports = usage(this.kind, raw, this.start.model.slug, this.seq);
    for (const report of reports) {
      this.emit(report);
      this.seq++;
      this.deadline();
    }
  }
  async finish(reason: Stop, error?: KodaError) {
    if (this.closed) return;
    this.closed = true;
    this.cleanup();
    if (this.interrupted) reason = 'interrupted';
    this.cancel();
    try {
      try {
        await this.marks;
      } finally {
        await this.release?.();
      }
    } catch {
      error = new KodaError('runtime.protocol_error');
      reason = 'error';
    }
    if (error) this.push({ type: 'runtime.error', error: error.toJSON() });
    this.push({ type: 'turn.completed', turnId: this.turn.turnId, stopReason: reason });
  }
  async *events() {
    if (this.consumed) throw new KodaError('agent.busy');
    this.consumed = true;
    for (;;) {
      const event = this.queue.shift();
      if (!event) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        continue;
      }
      this.bytes = Math.max(0, this.bytes - Buffer.byteLength(JSON.stringify(event)));
      yield event;
      if (event.type === 'turn.completed') return;
    }
  }
}
