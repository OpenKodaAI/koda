import type { TerminalView, TerminalSignInNotice } from '@koda/contracts/entities/terminals';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import type { TerminalDeps } from './ports';
import type { terminalRows } from './rows';
import type { monitorPorts } from './port-monitor';
import type { monitorHostPorts } from './host-ports';
import type { terminalAuthorization } from './authorization';
import { checkTarget, launchPlan, launchSignal, type Intent } from './launch';
import { deferred } from './bridge';
import { runPty } from './lifetime';
import { watchSignIn } from './sign-in-callbacks';
import { checkLink, closeSession, tmuxSession, type HostLink } from './tmux';
import { hostRecovery, type PendingLaunch } from './host-recovery';

type Live = ReturnType<typeof runPty> & {
  generation?: number;
  notices?: Map<number, TerminalSignInNotice>;
};
type Plan = Awaited<ReturnType<typeof launchPlan>>;
type Start = {
  check?: () => void;
  request?: AbortSignal | undefined;
  recovery?: HostLink;
  by?: Principal;
};
export function terminalRuntime(
  d: TerminalDeps,
  rows: ReturnType<typeof terminalRows>,
  monitor: ReturnType<typeof monitorPorts>,
  hostPorts: ReturnType<typeof monitorHostPorts>,
  access: ReturnType<typeof terminalAuthorization>,
) {
  const running = new Map<string, Live>();
  let active = 0;
  const pending = new Map<string, PendingLaunch>();
  const preparing = new Map<string, AbortController>();
  const ending = new Map<string, Promise<number>>();
  let closed = false;
  const busy = (id: string) => preparing.has(id) || pending.has(id) || ending.has(id);
  async function begin(plan: Plan, signal: AbortSignal, recover: boolean) {
    const {
      view: { id, cwd, cols, rows: height },
      link,
    } = plan;
    if (!link?.tmux || plan.view.kind !== 'user') return;
    const session = tmuxSession(d, link, d.workspace(link.hostId), id);
    if (recover) {
      if (!(await session.exists(signal))) {
        rows.transition(id, 'exited');
        throw new KodaError('terminal.exited');
      }
    } else {
      await session.create(cwd, cols, height, signal);
      try {
        rows.hosts.record(id, link.hostId);
      } catch (error) {
        await closeSession(d, link.hostId, id);
        throw error;
      }
    }
    return session;
  }
  async function fail(view: TerminalView, recover: boolean) {
    const { id, hostId } = view;
    if (recover) rows.connectionState(id, 'lost');
    else if (hostId && rows.hosts.owns(view) && !(await closeSession(d, hostId, id)))
      rows.remove(id, hostId);
    else rows.transition(id, 'exited');
  }
  function dispatch(
    plan: Plan,
    proc: Awaited<ReturnType<Plan['ws']['spawn']>>,
    tmux: Awaited<ReturnType<typeof begin>>,
  ) {
    const { view, link } = plan;
    const { id } = view;
    if (!proc.pty || !rows.current(id)) throw new KodaError('terminal.spawn_failed');
    if (plan.prefill) proc.write(Buffer.from(plan.prefill));
    access.invalidate(id);
    const changeSeq = rows.transition(id, 'running');
    const listener =
      view.kind === 'signin' && view.hostId
        ? undefined
        : view.hostId
          ? hostPorts.add(id, proc.pid, view, !!tmux)
          : monitor.add(id, proc.pid, view);
    const item: Live = runPty(d, rows, view, proc, proc.pty, listener?.hint, link, tmux);
    if (plan.callbacks && link) watchSignIn(d, plan.ws, link, id, proc, item.input, plan.callbacks);
    if (plan.callbacks) item.notices = new Map();
    if (plan.restart) item.generation = changeSeq;
    running.set(id, item);
    // A final snapshot or tmux check still owns the tab, but no longer owns a live PID.
    active++;
    monitor.activityChanged();
    const exited = () => {
      active--;
      listener?.remove();
      monitor.activityChanged();
    };
    void proc.exited.then(exited, exited);
    const remove = () => {
      if (running.get(id) === item) running.delete(id);
    };
    void item.exited.then(remove, remove);
    return { id, exited: item.exited, changeSeq };
  }
  async function spawn(
    plan: Plan,
    controller: AbortController,
    { check, request, recovery }: Start,
  ) {
    const { view, env, ws, argv, scrollback, timeoutMs, link } = plan;
    const { cols, rows: height, cwd } = view;
    const { signal, detach } = launchSignal(plan, controller, request);
    const ready = () => {
      check?.();
      if (plan.callbacks) {
        checkTarget(ws, view.hostId);
        plan.callbacks.check();
      }
      checkLink(d, link);
      if (signal.aborted || closed) throw new KodaError('terminal.spawn_failed');
    };
    let proc;
    try {
      signal.throwIfAborted();
      const tmux = await begin(plan, signal, !!recovery);
      ready();
      proc = await ws.spawn(tmux?.attach ?? argv, {
        owner: 'terminal',
        cwd,
        env,
        signal,
        timeoutMs,
        stdin: 'pipe',
        pty: { cols, rows: height, term: 'xterm-256color', scrollback },
      });
      ready();
      // Publishers can synchronously disconnect the caller when the session opens.
      detach();
      return dispatch(plan, proc, tmux);
    } catch (error) {
      detach();
      proc?.kill('SIGKILL');
      proc?.pty?.dispose?.();
      await fail(view, !!recovery);
      if (error instanceof KodaError && error.code === 'rpc.forbidden') throw error;
      throw new KodaError('terminal.spawn_failed');
    }
  }
  function ready(plan: Plan, recovery?: HostLink) {
    if (closed) throw new KodaError('core.shutting_down');
    checkLink(d, plan.link);
    if (plan.restart && plan.signal?.aborted) throw new KodaError('terminal.exited');
    plan.signal?.throwIfAborted();
    if (recovery && (!plan.link?.tmux || plan.link.signal !== recovery.signal))
      throw new KodaError('core.no_host');
  }
  async function launch(intent: Intent, start: Start = {}) {
    const plan = await launchPlan(d, intent);
    const { link, view } = plan;
    start.check?.();
    ready(plan, start.recovery);
    if (start.request?.aborted) throw new KodaError('terminal.spawn_failed');
    const controller = new AbortController();
    if (!start.recovery) {
      if (plan.restart) rows.restart(view);
      else rows.reserve(view);
    }
    const started = deferred<void>();
    pending.set(view.id, { link, controller, started: started.promise });
    try {
      return await spawn(plan, controller, start);
    } finally {
      pending.delete(view.id);
      started.resolve();
    }
  }
  async function restart(user: TerminalView, start: Start) {
    const { id } = user;
    if (busy(id)) throw new KodaError('rpc.invalid_input');
    access.invalidate(id);
    const controller = new AbortController();
    preparing.set(id, controller);
    try {
      if (start.recovery) rows.connectionState(id, 'reattaching');
      const by = start.by ? { by: start.by } : {};
      return await launch({ user, restart: user, signal: controller.signal, ...by }, start);
    } finally {
      preparing.delete(id);
    }
  }
  const unsubscribe = hostRecovery(d, rows, { running, ending, pending }, async (row, link) => {
    if (busy(row.id)) return;
    try {
      await restart(row, { recovery: link });
    } catch {
      rows.connectionState(row.id, 'lost');
    }
  });
  function cancelStart(id: string) {
    access.invalidate(id);
    preparing.get(id)?.abort();
    const waiting = pending.get(id);
    if (waiting) {
      waiting.controller.abort();
      return waiting.started;
    }
  }
  function removeSession(row: TerminalView) {
    if (row.hostId && rows.hosts.owns(row)) return closeSession(d, row.hostId, row.id);
  }
  async function stop(id: string, close: boolean) {
    const start = cancelStart(id);
    if (start) await start;
    const row = rows.requireRow(id);
    const removal = removeSession(row);
    const item = running.get(id);
    if (item) {
      item.stop(removal);
      await item.exited;
    }
    const removed = !removal || (await removal);
    if (close) return rows.remove(id, removed ? undefined : row.hostId);
    if (!removed) throw new KodaError('terminal.lost');
    if (removal && rows.current(id)?.state !== 'exited') return rows.transition(id, 'exited');
    return d.feed.head();
  }
  async function end(id: string, close: boolean) {
    if (ending.has(id)) throw new KodaError('rpc.invalid_input');
    const task = stop(id, close);
    ending.set(id, task);
    try {
      return await task;
    } finally {
      ending.delete(id);
    }
  }
  async function shutdown() {
    if (closed) return;
    closed = true;
    access.close();
    const recovery = unsubscribe();
    for (const controller of preparing.values()) controller.abort();
    for (const { controller } of pending.values()) controller.abort();
    for (const item of running.values()) item.disconnect();
    hostPorts.close();
    try {
      await Promise.all([
        recovery,
        monitor.close(),
        ...Array.from(pending.values(), (p) => p.started),
        ...Array.from(running.values(), (item) => item.exited),
        Promise.allSettled(ending.values()),
      ]);
    } finally {
      d.pty.close();
    }
  }
  return { running, activeCount: () => active, pending, busy, launch, restart, end, shutdown };
}
