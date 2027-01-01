import { editNamespace } from './namespace';
import { KodaError, type CancelTimer } from '../../kernel';
import { publishEvent } from '../../db';
import type { McpLauncher } from '../ports';
import { readServer, requireOwner, type Server } from './records';
import type { State } from './views';
import type { Kind } from './commands';
import type { Deps } from './prepare';
import { createLogs } from './logs';
import { launchPolicy } from './endpoint';

type Reason = 'preview' | 'use';
import { createDrafts, end, openSession, watchSession, type Session } from './session';
interface Entry {
  hostId: string | undefined;
  controller: AbortController;
  state: State;
  ready?: Session;
  pending?: Promise<Session>;
  stopping?: Promise<void>;
  draining?: Promise<void>;
  timer?: CancelTimer;
  failures: number[];
}
export function errorOf(e: unknown) {
  return e instanceof KodaError ? e : new KodaError('mcp.spawn_failed');
}
export function createLifecycle(d: Deps) {
  const entries = new Map<string, Entry>();
  const streams = new Map<string, ReturnType<typeof createLogs>>();
  function logs(id: string) {
    const existing = streams.get(id);
    if (existing) return existing;
    const next = createLogs(d, id);
    streams.set(id, next);
    return next;
  }
  let closed = false;
  function notify(
    row: Server,
    name: 'mcp.server_started' | 'mcp.server_stopped' | 'mcp.server_failed',
    error?: KodaError,
  ) {
    try {
      d.db.write((tx) => {
        publishEvent(
          d,
          tx,
          name,
          'system',
          error ? { serverId: row.id, code: error.code } : { serverId: row.id },
        );
        d.feed.append(tx, [{ topic: 'mcp', entityId: row.id, op: 'invalidate' }]);
      });
    } catch (refusal) {
      // Only the news is lost. A server that stopped has to leave the list, or it never starts again.
      note(row.id, refusal);
    }
  }
  /** For work that nobody waits for: what it throws goes to the log of the server. */
  function note(id: string, error: unknown) {
    logs(id).append(errorOf(error).code);
  }
  const drafts = createDrafts(d);
  const blocked = new Set<string>();
  async function mutate<T>(id: string, work: () => T | Promise<T>) {
    blocked.add(id);
    try {
      await stop(id);
      return await work();
    } finally {
      blocked.delete(id);
    }
  }
  async function stop(id: string) {
    const e = entries.get(id);
    if (!e) return d.onInvalidate(id);
    if (e.stopping) return e.stopping;
    e.stopping = Promise.resolve().then(async () => {
      try {
        if (e.ready) {
          await end(e.ready);
          notify(e.ready.row, 'mcp.server_stopped');
        } else {
          await e.draining;
          await e.pending?.catch(() => {});
        }
      } finally {
        // What it left behind must not keep the server from a new start.
        entries.delete(id);
      }
    });
    e.controller.abort(new KodaError('rpc.cancelled'));
    e.timer?.();
    d.onInvalidate(id);
    return e.stopping;
  }
  function idle(s: Session) {
    if (s.row.config.idleStopMs > 0 && !s.active)
      s.idle = d.clock.setTimer(s.row.config.idleStopMs, () => {
        stop(s.row.id).catch((error: unknown) => note(s.row.id, error));
      });
  }
  async function fail(e: Entry, row: Server, error: KodaError) {
    const id = row.id;
    if (entries.get(id) !== e || e.stopping || e.state.status === 'error') return;
    e.state = { status: 'error', error: error.messageRef };
    e.controller.abort();
    d.onInvalidate(id);
    if (e.ready) {
      const s = e.ready;
      delete e.ready;
      // A backoff timer may already be waiting when cleanup completes.
      e.draining = end(s).finally(() => {
        delete e.draining;
      });
      // It is awaited below, and by then it can have failed already.
      e.draining.catch(() => undefined);
    }
    if (!e.stopping) {
      logs(id).append(error.code);
      await recordFailure(e, row, error);
    }
    await e.draining;
  }
  /** A server that ended with the link to its host did not fail: the next call starts it again. */
  async function ended(e: Entry, s: Session) {
    const { gone } = s.open;
    // Only a host needs the wait. Here a retry can be due in this very turn.
    if (gone && (await gone)) await stop(s.row.id);
    else await fail(e, s.row, new KodaError('mcp.spawn_failed'));
  }
  async function recordFailure(e: Entry, row: Server, error: KodaError) {
    const id = row.id;
    if (error.code === 'mcp.consent_required') {
      await editNamespace(d, row, undefined, (tx) => {
        tx.conn
          .prepare(
            'UPDATE mcp_servers SET enabled=0,consented_hash=NULL WHERE id=? AND config_hash=?',
          )
          .run(id, row.hash);
        publishEvent(d, tx, 'mcp.consent_required', 'system', { serverId: id });
        d.feed.append(tx, [{ topic: 'mcp', entityId: id, op: 'invalidate' }]);
      });
      return;
    }
    if (error.code === 'mcp.auth_required') e.state.attention = 'auth';
    if (error.code === 'mcp.runtime_missing') e.state.attention = 'runtime-missing';
    if (
      !readServer(d, id).enabled ||
      !['mcp.spawn_failed', 'mcp.initialize_timeout'].includes(error.code)
    )
      return;
    const now = d.clock.now();
    e.failures = e.failures.filter((t) => now - t < 600000);
    e.failures.push(now);
    if (e.failures.length >= 5) {
      notify(row, 'mcp.server_failed', error);
      return;
    }
    const delay = 1000 * 2 ** (e.failures.length - 1) * (0.8 + 0.4 * d.random());
    e.timer = d.clock.setTimer(Math.round(delay), () => {
      retry(id, e).catch((error: unknown) => note(id, error));
    });
  }
  async function retry(id: string, e: Entry) {
    await e.draining;
    if (entries.get(id) !== e || e.stopping) return;
    delete e.timer;
    void acquire(id, 'use').then(
      (lease) => lease.release(),
      () => {},
    );
  }
  function entry(hostId: string | undefined, failures: number[] = []): Entry {
    return { hostId, controller: new AbortController(), state: { status: 'starting' }, failures };
  }
  function checkAvailable(e: Entry) {
    if (e.stopping || e.draining || (e.controller.signal.aborted && e.state.status !== 'error'))
      throw new KodaError('mcp.not_running');
    if (e.timer || e.failures.length >= 5) throw new KodaError('mcp.not_running');
  }
  function attempt(row: Server, reason: Reason) {
    const id = row.id;
    let e = entries.get(id);
    if (e) checkAvailable(e);
    if (!e || (!e.pending && !e.ready)) {
      const fresh = entry(row.config.hostId, e?.failures);
      entries.set(id, fresh);
      e = fresh;
      fresh.pending = openSession(d, row, logs(row.id), fresh.controller, reason)
        .then(async (s) => {
          if (fresh.stopping || s.lost) {
            await end(s);
            throw new KodaError(fresh.stopping ? 'rpc.cancelled' : 'mcp.spawn_failed');
          }
          fresh.ready = s;
          fresh.state = { status: 'running' };
          watchSession(d, s, fresh.controller.signal, () => {
            ended(fresh, s).catch((error: unknown) => note(id, error));
          });
          notify(row, 'mcp.server_started');
          return s;
        })
        .catch(async (err) => {
          const error = errorOf(err);
          await fail(fresh, row, error);
          throw error;
        })
        .finally(() => {
          delete fresh.pending;
        });
    }
    return e;
  }
  function authorized(id: string, reason: Reason, signal?: AbortSignal) {
    if (closed || signal?.aborted) throw new KodaError('rpc.cancelled');
    const row = readServer(d, id);
    requireOwner(d.db, row.config.scope);
    if (row.hash !== row.accepted) throw new KodaError('mcp.consent_required');
    if (!row.enabled && reason === 'use') throw new KodaError('mcp.not_running');
    if (blocked.has(id)) throw new KodaError('mcp.not_running');
    return row;
  }
  async function acquire(id: string, reason: Reason, signal?: AbortSignal) {
    const row = authorized(id, reason, signal);
    const e = attempt(row, reason);
    const s = e.ready ?? (await e.pending);
    if (!s || e.ready !== s || e.stopping || entries.get(id) !== e || s.row.hash !== row.hash)
      throw new KodaError('mcp.not_running');
    requireOwner(d.db, row.config.scope);
    s.idle?.();
    s.active++;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        s.active--;
        if (e.ready === s && !e.controller.signal.aborted) idle(s);
      }
    };
    if (signal?.aborted) {
      release();
      throw new KodaError('rpc.cancelled');
    }
    return { peer: s.peer, policy: launchPolicy(row), release };
  }
  async function stopRuntime(kind: Kind) {
    const ids = [...entries]
      .filter(([, e]) => d.runtime.uses(e.controller, kind))
      .map(([id]) => id);
    await Promise.all(ids.map(stop));
    return ids;
  }
  const stopAll = async () => {
    await Promise.all([drafts.stopAll(), ...[...entries.keys()].map(stop)]);
  };
  async function stopHost(hostId: string) {
    const on = [...entries].filter(([, e]) => e.hostId === hostId);
    await Promise.all([drafts.stopHost(hostId), ...on.map(([id]) => stop(id))]);
  }
  const logStream: McpLauncher['logs'] = ({ serverId, after }, caller) => {
    readServer(d, serverId);
    return logs(serverId).read(after, caller.signal);
  };
  return {
    acquire,
    stop,
    stopAll,
    stopHost,
    stopRuntime,
    logs: logStream,
    state: (id: string) => entries.get(id)?.state,
    mutate,
    draft: drafts.start,
    async close() {
      closed = true;
      await stopAll();
      for (const stream of streams.values()) stream.close();
    },
  };
}
