import { KodaError, type CancelTimer } from '../../kernel';
import type { McpPeer, McpServerPolicy } from '../ports';
import { readServer, requireOwner, type Server } from './records';
import type { Deps, Preview } from './prepare';
import { createLogs, type ServerLogs } from './logs';
import { launchPolicy, openEndpoint } from './endpoint';
type Reason = 'preview' | 'use';
type Opened = Awaited<ReturnType<typeof openEndpoint>>;
export interface Session {
  row: Server;
  peer: McpPeer;
  policy: McpServerPolicy;
  open: Opened;
  active: number;
  lost?: boolean;
  onLoss?: () => void;
  idle?: CancelTimer;
  ping?: CancelTimer;
}
function monitorPeer(s: Session) {
  const closed = s.peer.client.onclose;
  s.peer.client.onclose = () => {
    try {
      closed?.();
    } finally {
      s.lost = true;
      s.onLoss?.();
    }
  };
}

export async function openSession(
  d: Deps,
  row: Server,
  logs: ServerLogs,
  controller: AbortController,
  reason: Reason,
  preview?: Preview,
  draft = false,
): Promise<Session> {
  const policy = launchPolicy(row);
  const { signal } = controller;
  const open = await openEndpoint(d, row, logs, controller, preview);
  let s: Session | undefined;
  try {
    if (signal.aborted) throw new KodaError('rpc.cancelled');
    const timeout = d.clock.setTimer(open.firstStart ? 60_000 : 30_000, () =>
      controller.abort(new KodaError('mcp.initialize_timeout')),
    );
    let peer: McpPeer;
    try {
      peer = await d.dialer.connect(policy, open.endpoint, signal);
    } finally {
      timeout();
    }
    s = { row, policy, peer, open, active: 0 };
    monitorPeer(s);
    if (signal.aborted) throw signal.reason;
    if (reason === 'use') await d.onReady(peer, policy);
    if (signal.aborted) throw signal.reason;
    if (!draft) {
      requireOwner(d.db, row.config.scope);
      if (readServer(d, row.id).hash !== row.hash) throw new KodaError('mcp.hash_stale');
    }
    return s;
  } catch (error) {
    const lost = s?.lost;
    await s?.peer.close().catch(() => {});
    await open.close();
    if (signal.reason instanceof KodaError) throw signal.reason;
    if (lost) throw new KodaError('mcp.spawn_failed');
    throw error;
  }
}

export function watchSession(d: Deps, s: Session, signal: AbortSignal, onLoss: () => void) {
  const interval = s.row.config.transport === 'stdio' ? 30000 : 60000;
  function ping(delay: number, missed = 0) {
    s.ping = d.clock.setTimer(delay, () => {
      if (signal.aborted) return;
      void s.peer.client.ping({ timeout: 15000 }).then(
        () => {
          if (!signal.aborted) ping(Math.min(delay * 2, 300000));
        },
        () => {
          if (signal.aborted) return;
          // A server that does one thing at a time answers no ping while it works on a call. The
          // call has a time limit of its own, after which a dead server misses its pings (R5859).
          if (s.active) ping(interval, missed);
          else if (missed >= 2) onLoss();
          else ping(interval, missed + 1);
        },
      );
    });
  }
  const lost = () => {
    if (!signal.aborted) onLoss();
  };
  s.onLoss = lost;
  if (s.open.endpoint.transport === 'stdio') void s.open.endpoint.child.exited.then(lost, lost);
  ping(interval);
}

export async function end(s: Session) {
  s.idle?.();
  s.ping?.();
  try {
    await s.peer.close().catch(() => {});
  } finally {
    await s.open.close();
  }
}
export function createDrafts(d: Deps) {
  const pending = new Map<AbortController, { hostId?: string; result: Promise<unknown> }>();
  async function run(row: Server, controller: AbortController, preview?: Preview, said?: string[]) {
    const logs = createLogs(d, row.id);
    try {
      const s = await openSession(d, row, logs, controller, 'preview', preview, true);
      const timeout = d.clock.setTimer(15000, () => controller.abort());
      try {
        return {
          protocolVersion: s.peer.protocolVersion,
          tools: await d.listDraftTools(s.peer, controller.signal),
        };
      } finally {
        timeout();
        await end(s);
      }
    } finally {
      // The program has ended here, and what it wrote has arrived.
      said?.push(...logs.said());
      logs.close();
    }
  }
  async function stop(some: [AbortController, { result: Promise<unknown> }][]) {
    for (const [controller] of some) controller.abort();
    await Promise.allSettled(some.map(([, { result }]) => result));
  }
  return {
    /** `said` gets the last lines of the server's own error output. */
    async start(row: Server, signal: AbortSignal, preview?: Preview, said?: string[]) {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      const result = run(row, controller, preview, said);
      const { hostId } = row.config;
      pending.set(controller, { ...(hostId ? { hostId } : {}), result });
      try {
        return await result;
      } finally {
        pending.delete(controller);
        signal.removeEventListener('abort', abort);
      }
    },
    stopAll: () => stop([...pending]),
    stopHost: (hostId: string) => stop([...pending].filter(([, one]) => one.hostId === hostId)),
  };
}
