import { posix, win32 } from 'node:path';
import { runtimeRoot } from '../../context';
import { KodaError } from '../../kernel';
import type { ExternalStart } from '../../runtimes';
import { assertCurrent } from './authority';
import type { CliRequest, CliTarget, CliLease } from './ports';
import { reusable, type Spec } from './reuse';
import { checkPin, pin, saved, state, processEvent } from './state';
import { interrupt, key, type Attempt, type CliHost, type Instance } from './host';

async function root(input: CliRequest, lease: CliLease) {
  const { cwd, workspace } = lease;
  const path = workspace.platform === 'win32' ? win32 : posix;
  if (!path.isAbsolute(cwd) || (await workspace.realpath(cwd)) !== cwd)
    throw new KodaError('runtime.blocked_by_policy');
  if (!input.external) return;
  const dir = lease.outputDir;
  if (!dir) throw new KodaError('runtime.blocked_by_policy');
  const expected = runtimeRoot(dir, {
    instructionSource: 'external',
    conversationId: input.conversationId,
  });
  if (path.join(expected, '.').replace(/[\\/]+$/, '') !== cwd)
    throw new KodaError('runtime.blocked_by_policy');
}
function verifyCapabilities(
  { runtime, caps }: Pick<Instance, 'runtime' | 'caps'>,
  target: CliTarget,
) {
  if (runtime.kind !== target.runtime || !caps.permissionModes.includes(target.mode))
    throw new KodaError('runtime.blocked_by_policy');
}
function makeInstance(
  { input, target, model, instructions }: Spec,
  lease: CliLease,
  { runtime, caps }: Pick<Instance, 'runtime' | 'caps'>,
  externalId: string | null | undefined,
): Instance {
  const owner = new AbortController();
  const start: ExternalStart = {
    sessionId: input.sessionId,
    agentId: input.agentId,
    credentialId: target.credentialId,
    installation: target.installation,
    cwd: lease.cwd,
    hostId: target.hostId,
    drive: target.hostId ? 'ssh-channel' : 'local',
    model,
    workspace: lease.workspace,
    permissionMode: target.mode,
    instructions,
    bridge: null,
    ...(externalId && caps.resume ? { resumeExternalId: externalId } : {}),
    signal: owner.signal,
  };
  return {
    start,
    input,
    target,
    runtime,
    caps,
    lease,
    owner,
    live: null,
    pid: null,
  };
}
export function createProcesses(host: CliHost) {
  const { ctx, deps } = host;
  const sessions = new Map<string, Instance>();
  const starting = new Map<string, Instance>();
  const capped = new Map<string, number>();
  const denied = new Map<string, CliTarget>();
  const tasks = new Set<Promise<void>>();
  function track(p: Promise<void>) {
    tasks.add(p);
    void p.finally(() => tasks.delete(p)).catch(() => {});
    return p;
  }
  async function release(s: Instance) {
    if (s.live || s.pid !== null || !s.lease) return;
    const lease = s.lease;
    s.lease = null;
    await track(lease.release());
  }
  function dispose(s: Instance) {
    if (s.close) return s.close;
    interrupt(s, 'shutdown');
    s.owner.abort();
    s.compact?.abort();
    const task = async () => {
      try {
        // Cancellation can arrive between the launch callback and receipt of the handle.
        await s.opening;
        if (s.handle) await s.runtime.dispose(s.handle);
      } finally {
        if (sessions.get(key(s.input)) === s) sessions.delete(key(s.input));
        await release(s);
      }
    };
    s.close = track(task());
    return s.close;
  }
  function lifecycle(
    start: ExternalStart,
    event: { type: 'started' | 'exited'; pid: number; externalId: string | null },
  ) {
    const s = sessions.get(key(start));
    if (!s || s.start !== start) return;
    if (event.type === 'started') {
      if (s.pid !== null || s.close || !s.live || !s.lease?.valid())
        throw new KodaError('runtime.ack_stale');
      assertCurrent(ctx, deps, s.live.runId, s.input, s.target);
      s.pid = event.pid;
    } else {
      if (s.pid !== event.pid) return;
      s.pid = null;
      s.compact?.abort();
      state(ctx, s, 'idle');
      capped.clear();
      void release(s).catch(() => {});
      if (ctx.db.conn.open) ctx.db.write((tx) => ctx.poke(tx));
    }
    processEvent(ctx, deps, s, event.type);
  }
  async function established(start: ExternalStart, pid: number, id: string) {
    const s = sessions.get(key(start));
    if (!s || s.start !== start || s.pid !== pid || s.close || !s.live || !s.lease?.valid())
      throw new KodaError('runtime.ack_stale');
    assertCurrent(ctx, deps, s.live.runId, s.input, s.target);
    const prior = saved(ctx, s.input);
    if (
      !id ||
      id.length > 512 ||
      deps.context.redactor.redact(id).text !== id ||
      (prior?.external_id && prior.external_id !== id)
    )
      throw new KodaError('runtime.bridge_cross_session');
    state(ctx, s, 'live', id);
  }
  async function connect(target: CliTarget) {
    const runtime = deps.runtimes.select(target.installation);
    return { runtime, caps: await runtime.capabilities({ credentialId: target.credentialId }) };
  }
  async function reuseOrRetire(spec: Spec) {
    const { input } = spec;
    const prior = sessions.get(key(input));
    if (prior?.live) throw new KodaError('agent.busy');
    if (!prior || reusable(prior, spec)) return prior;
    await dispose(prior);
  }
  async function acquire(spec: Spec, a: Attempt) {
    const { input, target } = spec;
    const runId = a.runId,
      signal = a.stop.signal;
    const cached = await reuseOrRetire(spec);
    const client = cached ?? (await connect(target));
    const { caps } = client;
    verifyCapabilities(client, target);
    assertCurrent(ctx, deps, runId, input, target);
    const lease = cached?.lease ?? (await deps.lease({ ...input, target, runId, signal }));
    try {
      await root(input, lease);
      const prev = checkPin(ctx, input, target, lease.cwd);
      assertCurrent(ctx, deps, runId, input, target);
      if (signal.aborted || !lease.valid() || cached?.close)
        throw new KodaError('runtime.ack_stale');
      const s = cached ?? makeInstance(spec, lease, client, prev?.external_id);
      s.start.workspace = lease.workspace;
      // The same powers as before, with what the policy says of them now.
      s.target = target;
      pin(ctx, s, runId, caps.resume);
      s.input = input;
      s.lease = lease;
      s.live = a;
      sessions.set(key(input), s);
      starting.set(runId, s);
      return s;
    } catch (error) {
      if (cached?.lease) await dispose(cached);
      else await lease.release();
      throw error;
    }
  }
  async function open(s: Instance) {
    let opened!: () => void;
    s.opening = new Promise<void>((resolve) => {
      opened = resolve;
    });
    try {
      if (!s.handle) s.handle = await s.runtime.start(s.start);
      else if (s.pid === null) await s.runtime.resume(s.handle);
      if (
        s.pid === null ||
        s.handle.agentId !== s.input.agentId ||
        s.handle.sessionId !== s.input.sessionId
      )
        throw new KodaError('runtime.bridge_cross_session');
      return s.handle;
    } finally {
      delete s.opening;
      opened();
    }
  }
  async function finish(s: Instance) {
    const a = s.live;
    if (!a) return;
    try {
      await s.lease?.afterTurn(a.runId);
    } catch (error) {
      await dispose(s);
      throw error;
    } finally {
      s.live = null;
      starting.delete(a.runId);
      if (s.pid !== null && capped.size) {
        capped.clear();
        ctx.db.write((tx) => ctx.poke(tx));
      }
      await release(s);
    }
  }
  return {
    sessions,
    starting,
    denied,
    capped,
    lifecycle,
    established,
    acquire,
    open,
    finish,
    dispose,
    async close() {
      await Promise.allSettled([...sessions.values()].map(dispose));
      await Promise.allSettled(tasks);
    },
  };
}
export type Processes = ReturnType<typeof createProcesses>;
