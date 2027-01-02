import * as z from 'zod';
import { KodaError, isKodaError, type CancelTimer } from '../../kernel';
import type { ProcessHandle } from '../../workspace';
import type { ExternalKind, ExternalStart } from '../ports';
import { acp } from './acp';
import { claude } from './claude';
import { codex } from './codex';
import { command } from './config';
import { copilot } from './copilot';
import type { AdapterLaunch, AdapterDeps, PreparedBridge } from './ports';
import type { Channel, Protocol, Stop } from './protocol';
import type { Turn } from './turn';

export function check(
  start: ExternalStart,
  launch: AdapterLaunch,
  kind: ExternalKind,
  shot: boolean,
) {
  if (start.signal.aborted) throw new KodaError('runtime.killed');
  if (shot && !launch.oneShot) throw new KodaError('runtime.one_shot_unsupported');
  if (!launch.argv[0] || !launch.revision) throw new KodaError('runtime.not_installed');
  if (shot) return;
  if (
    start.bridge &&
    !launch.helper &&
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/mcp$/.test(start.bridge.url)
  )
    throw new KodaError('runtime.blocked_by_policy');
  checkMode(start, launch, kind);
}
function checkMode(start: ExternalStart, launch: AdapterLaunch, kind: ExternalKind) {
  const mode = start.permissionMode;
  if (mode === 'full-access' && !launch.fullAccessAuthorized)
    throw new KodaError('runtime.blocked_by_policy');
  const valid =
    kind === 'claude-cli'
      ? launch.mediation === 'none'
        ? mode === 'plan' || mode === 'full-access'
        : !!start.bridge && ['http-hook', 'helper'].includes(launch.mediation)
      : kind === 'acp'
        ? launch.mediation === 'acp'
        : launch.mediation === 'handler';
  if (!valid) throw new KodaError('runtime.blocked_by_policy');
}

function connect(kind: ExternalKind, c: Channel, id: string, token: string) {
  switch (kind) {
    case 'codex':
      return codex(c);
    case 'claude-cli':
      return claude(c, id);
    case 'acp':
      return acp(c);
    case 'copilot':
      return copilot(c, token);
  }
}

export class Process {
  protocol: Protocol | undefined;
  proc: ProcessHandle | undefined;
  private exited = false;
  private spawning: Promise<ProcessHandle> | undefined;
  private done = Promise.resolve();
  private cancel: CancelTimer = () => {};
  private closing: Promise<void> | undefined;
  private failed = false;
  compacting = false;
  private release: () => Promise<void> = async () => {};
  constructor(
    private deps: AdapterDeps,
    private kind: ExternalKind,
    private binding: ExternalStart,
    readonly start: ExternalStart,
    readonly launch: AdapterLaunch,
    readonly shot: boolean,
    private active: () => Turn | undefined,
    private complete: (reason: Stop, error?: KodaError) => void,
    private exit: (released: Promise<void>) => void,
    private bridge?: Pick<PreparedBridge, 'check' | 'close' | 'scratch' | 'spawn'>,
  ) {}
  private lifecycle(type: 'started' | 'exited') {
    if (!this.shot && this.proc)
      this.deps.lifecycle(this.binding, {
        type,
        pid: this.proc.pid,
        externalId: this.protocol?.id ?? this.start.resumeExternalId ?? null,
      });
  }
  private channel(proc: ProcessHandle): Channel {
    const active = this.active;
    const identity = () => this.protocol?.id ?? this.start.resumeExternalId ?? null;
    return {
      deps: this.deps,
      start: this.start,
      proc,
      launch: this.launch,
      oneShot: this.shot,
      get id() {
        return identity();
      },
      get interrupted() {
        return !active() || !!active()?.interrupted;
      },
      emit: (event) => {
        const turn = active();
        if (turn) return turn.emit(event);
        if (
          !this.shot &&
          this.compacting &&
          !this.exited &&
          event.type === 'compaction.completed'
        ) {
          this.compacting = false;
          this.deps.compacted?.(this.binding, proc.pid, event);
        }
      },
      report: (raw) => active()?.report(raw),
      complete: (reason) => this.complete(reason),
      fail: () => {
        this.failed = true;
        this.complete('error', new KodaError('runtime.protocol_error'));
        void this.stop();
      },
      permit: async (id, tool, input, signal) =>
        (await active()?.callback(id, tool, input, true, signal)) === true,
      client: async (id, tool, input, signal) => active()?.callback(id, tool, input, false, signal),
    };
  }
  async open() {
    const { deps, start, kind, shot, launch } = this;
    const id = start.resumeExternalId ?? deps.uuid();
    const token = kind === 'copilot' ? deps.uuid() : '';
    const temp =
      kind === 'claude-cli' ? await (this.bridge?.scratch ?? deps.scratch)(this.binding) : null;
    if (this.closing) {
      await temp?.close();
      throw new KodaError('runtime.killed');
    }
    if (temp) this.release = () => temp.close();
    const argv = await command(start, launch, temp, id, shot);
    await temp?.check?.();
    await this.bridge?.check?.();
    check(start, launch, kind, shot);
    if (this.closing) throw new KodaError('runtime.killed');
    const spawn = this.bridge?.spawn ?? start.workspace.spawn;
    this.spawning = spawn(argv, {
      env: token ? { ...launch.env, COPILOT_CONNECTION_TOKEN: token } : launch.env,
      ...(token
        ? { runtimeEnvKeys: ['COPILOT_CONNECTION_TOKEN'] }
        : kind === 'acp' && launch.runtimeEnvKeys
          ? { runtimeEnvKeys: launch.runtimeEnvKeys }
          : {}),
      cwd: start.cwd,
      signal: new AbortController().signal,
      timeoutMs: 0,
      stdin: 'pipe',
      stdoutOnly: true,
      owner: 'runtime',
      streaming: start.drive === 'ssh-channel',
      sandboxed: launch.sandboxed,
    });
    const proc = await this.spawning;
    this.proc = proc;
    this.done = proc.exited.then(
      () => this.onExit(),
      (error: unknown) => this.onExit(error),
    );
    this.lifecycle('started');
    if (this.closing || start.signal.aborted) throw new KodaError('runtime.killed');
    await this.negotiate(proc, id, token);
  }
  private async negotiate(proc: ProcessHandle, id: string, token: string) {
    const { deps, start, kind, shot } = this;
    let abort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      abort = () => reject(new KodaError('runtime.killed'));
      start.signal.addEventListener('abort', abort, { once: true });
    });
    let cancel: CancelTimer = () => {};
    const timeout = new Promise<never>((_, reject) => {
      cancel = deps.clock.setTimer(30000, () => reject(new KodaError('runtime.start_timeout')));
    });
    try {
      this.protocol = await Promise.race([
        connect(kind, this.channel(proc), id, token),
        aborted,
        timeout,
        proc.exited.then(() => {
          throw new KodaError('runtime.process_exited');
        }),
      ]);
      const externalId = z.string().min(1).max(128).parse(this.protocol.id);
      if (
        this.failed ||
        this.exited ||
        (start.resumeExternalId && externalId !== start.resumeExternalId)
      )
        throw new KodaError('runtime.protocol_error');
      if (!shot) await deps.established(this.binding, proc.pid, externalId);
    } catch (e) {
      throw isKodaError(e) ? e : new KodaError('runtime.protocol_error');
    } finally {
      start.signal.removeEventListener('abort', abort);
      cancel();
    }
  }
  private async releaseResources() {
    const bridge = this.bridge;
    this.bridge = undefined;
    try {
      await this.release();
    } finally {
      try {
        await bridge?.close();
      } finally {
        this.launch.releaseChild?.();
      }
    }
  }
  /** A host that went away is told from a CLI that ended by itself (L05 §4.3). */
  private async onExit(error?: unknown) {
    const lost = isKodaError(error) && error.code === 'host.offline';
    this.exited = true;
    this.cancel();
    this.complete('error', new KodaError(lost ? 'host.offline' : 'runtime.process_exited'));
    try {
      this.lifecycle('exited');
    } finally {
      this.exit(this.done);
      if (!this.closing) void this.protocol?.close().catch(() => {});
      await this.releaseResources();
    }
  }
  interrupt() {
    const proc = this.proc;
    if (!proc || this.exited) return;
    this.cancel();
    this.cancel = this.deps.clock.setTimer(5000, () => {
      proc.kill('SIGTERM');
      this.cancel = this.deps.clock.setTimer(5000, () => proc.kill('SIGKILL'));
    });
    void this.protocol?.interrupt().catch(() => {});
  }
  acknowledged() {
    this.cancel();
  }
  stop() {
    this.closing ??= this.close();
    return this.closing;
  }
  private async close() {
    if (!this.proc && this.spawning) await this.spawning.catch(() => {});
    if (!this.proc) return this.releaseResources();
    if (!this.exited) {
      this.cancel();
      void this.protocol?.close().catch(() => {});
      this.proc.kill('SIGKILL');
    }
    await this.done;
  }
}
