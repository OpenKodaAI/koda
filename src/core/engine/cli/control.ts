import type { HoldReason } from '@koda/contracts/entities/session';
import type { InterruptReason } from '@koda/contracts/entities/runtime';
import { publishEvent, type WriteTx } from '../../db';
import type { ExternalStart, ExternalKind, ExternalTurn } from '../../runtimes';
import { hasUnknownStep, requireRun, type RunRow } from '../runs/rows';
import { assertCurrent, checked, request, sameTarget } from './authority';
import { interrupt, key, type CliHost, type Instance } from './host';
import type { Processes } from './process';
import type { CliTarget } from './ports';
import { latestSteer, transcript } from './prompt';
import { identity, state } from './state';

function reasonFor(rule: string, hold?: HoldReason): InterruptReason | undefined {
  switch (rule) {
    case '31a':
    case '31b':
      return hold === 'budget' ? 'budget' : 'hold';
    case '12a':
      return 'approval-expired';
    case '19':
      return 'kill-switch';
    case '32':
      return 'shutdown';
    case '17a':
    case '24':
      return 'user';
  }
}
export function control(host: CliHost, pool: Processes) {
  const { ctx, transitions, deps } = host;
  const retries = new Set<string>();
  const { denied } = pool;
  const draining = new Set<string>();
  function active(start: ExternalStart, turn: ExternalTurn, pid: number) {
    const s = pool.sessions.get(key(start));
    if (
      !s ||
      s.start !== start ||
      s.pid !== pid ||
      s.live?.turn !== turn ||
      turn.signal.aborted ||
      !s.lease?.valid() ||
      s.close
    )
      return false;
    try {
      assertCurrent(ctx, deps, turn.runId, s.input, s.target, true);
      return true;
    } catch {
      return false;
    }
  }
  function hold(s: Instance, incident = false) {
    if (incident) state(ctx, s, 'lost');
    if (s.live) {
      denied.set(s.live.runId, s.target);
      transitions.apply(s.live.runId, 'condition', 'system', {
        holdReason: 'runtime-unavailable',
        ...(incident ? { errorCode: 'runtime.bridge_cross_session' } : {}),
      });
    }
    void pool.dispose(s).catch(() => {});
  }
  function canSteer(runId: string) {
    const s = pool.starting.get(runId);
    return !!(
      s?.caps.steer === 'native' &&
      s.live?.started &&
      s.pid &&
      s.live.turn &&
      active(s.start, s.live.turn, s.pid)
    );
  }
  function steer(runId: string, rotate: () => string) {
    const s = pool.starting.get(runId);
    const a = s?.live;
    const id = latestSteer(host, runId),
      run = deps.context.runs.run(runId);
    if (!a?.turn || !s?.handle || !id || !run || !canSteer(runId)) return false;
    const turn = a.turn,
      handle = s.handle;
    const send = async () => {
      if (!s.pid || !active(s.start, turn, s.pid)) return;
      const next = transcript(host, run, id);
      const status = await s.runtime.steer(handle, { ...turn, message: next.text });
      if (status !== 'injected' || a.stop.signal.aborted) {
        interrupt(s, 'user');
        return;
      }
      next.started();
      a.flush?.();
      a.messageId = rotate();
    };
    a.steer = (a.steer ?? Promise.resolve()).then(send).catch(() => interrupt(s, 'user'));
    return true;
  }
  function cap(s: Instance) {
    let current: CliTarget | undefined;
    try {
      current = checked(deps, s.input);
    } catch {
      // An unconfirmed grant falls back to the read-only marker.
    }
    const mode = current && current.mode !== 'full-access' ? current.mode : 'plan';
    const decides = current?.decides ?? mode;
    if (
      current &&
      s.live?.turn &&
      current.mode !== 'full-access' &&
      s.target.mediation !== 'none' &&
      sameTarget({ ...s.target, mode, decides, ackId: null }, { ...current, decides })
    ) {
      // All callbacks re-enter the bridge. Narrow its bound run before accepting another request.
      const runId = s.live.runId;
      ctx.db.write((tx) =>
        tx.conn.prepare('update runs set permission_mode=? where id=?').run(decides, runId),
      );
      s.input = { ...s.input, mode: decides };
      s.target = current;
    } else hold(s);
    return mode;
  }
  function revoked(runtime: ExternalKind, targetKey: string) {
    const rows = ctx.db.conn
      .prepare(
        `select r.session_id as sessionId,r.agent_id as agentId,s.conversation_id as conversationId
    from runtime_sessions r join sessions s on s.id=r.session_id where r.runtime=? and coalesce(r.host_id,'local')=? and r.permission_mode='full-access'`,
      )
      .all(runtime, targetKey) as { sessionId: string; agentId: string; conversationId: string }[];
    for (const row of rows) {
      const s = pool.sessions.get(key(row));
      const mode = s ? cap(s) : 'plan';
      ctx.db.write((tx) => {
        tx.conn
          .prepare(
            'update runtime_sessions set permission_mode=?,full_access_ack_id=null,updated_at=? where session_id=? and agent_id=?',
          )
          .run(mode, ctx.clock.now(), row.sessionId, row.agentId);
        ctx.touch(tx, row.conversationId, row.agentId);
      });
    }
  }
  /**
   * Stop the processes signed in to a login that was removed or signed out (R4063). A removal also
   * holds their runs. A sign-out leaves a running turn to report its own failure.
   */
  function loginEnded(credentialId: string, removed: boolean): Promise<void> | null {
    const own = [...pool.sessions.values()].filter(
      (s) => s.target.credentialId === credentialId && (removed || !s.live),
    );
    if (!own.length) return null;
    for (const s of own) if (s.live) hold(s);
    return Promise.allSettled(own.map((s) => pool.dispose(s))).then(() => {});
  }
  return {
    active,
    revoked,
    loginEnded,
    canSteer,
    steer,
    draining(row: RunRow) {
      const attempt = pool.sessions.get(
        key({ sessionId: row.session_id, agentId: row.agent_id }),
      )?.live;
      if (!attempt) return draining.has(row.id);
      draining.add(attempt.runId);
      return true;
    },
    blocking(row: RunRow): HoldReason | null {
      if (row.runtime === 'native') return null;
      if ((pool.capped.get(row.id) ?? 0) > ctx.clock.now()) return 'task-limit';
      if (row.hold_reason === 'runtime-unavailable') {
        try {
          const current = checked(deps, request(ctx, deps, row));
          const blocked = denied.get(row.id);
          if (blocked && sameTarget(blocked, current)) return 'runtime-unavailable';
        } catch {
          return 'runtime-unavailable';
        }
      }
      return null;
    },
    crossSession(start: ExternalStart, pid: number) {
      const s = pool.sessions.get(key(start));
      if (s?.start === start && s.pid === pid) hold(s, true);
    },
    leaving(tx: WriteTx, runId: string, rule: string, hold?: HoldReason) {
      const reason = reasonFor(rule, hold);
      const s = pool.starting.get(runId);
      if (reason && s) {
        const live = s.live;
        tx.afterCommit(() => {
          if (live && s.live === live) {
            draining.add(runId);
            interrupt(s, reason);
          }
        });
        if (s.pid !== null)
          publishEvent(
            { events: ctx.events, domainBus: deps.domainBus },
            tx,
            'runtime.killed',
            'system',
            { ...identity(s.start), reason },
          );
      }
      if (reason || rule === '36' || rule === '36a') {
        deps.approvals.cancel(
          { runId },
          rule === '36' ? 'core_restart' : rule === '19' ? 'kill_switch' : 'run_stopped',
          tx,
        );
        deps.cancelInputs(runId, tx);
      }
      if (['24', '25', '26', '36a'].includes(rule)) {
        denied.delete(runId);
        pool.capped.delete(runId);
      }
    },
    reraise(runId: string) {
      if (requireRun(ctx.db, runId).runtime === 'native') return false;
      return ctx.db.write((tx) => {
        if (!deps.approvals.reraiseBeforeTurn(runId, tx)) return false;
        transitions.apply(runId, 'approval_requested', 'system', {}, tx);
        return true;
      });
    },
    retryAfterDrain(runId: string) {
      retries.add(runId);
    },
    drained(runId: string) {
      if (draining.delete(runId)) ctx.poke();
      if (!retries.delete(runId) || hasUnknownStep(ctx.db, runId)) return;
      if (requireRun(ctx.db, runId).status === 'interrupted')
        transitions.apply(runId, 'resume', 'system');
    },
  };
}
