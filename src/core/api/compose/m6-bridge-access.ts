import { KodaError } from '../../kernel';
import { runtimeKindOf, type ExternalStart, type ExternalTurn } from '../../runtimes';
import type { Kernel } from './types';
import type { M6BridgeDeps } from './m6-bridge';

export const blocked = () => new KodaError('runtime.blocked_by_policy');

export function runtimeAccess(k: Kernel, d: M6BridgeDeps, start: ExternalStart) {
  const { guardrails, taint } = d.m3.guardrails.policy;
  const { registry } = d.m3.tools;
  const { agentId, sessionId, hostId } = start;
  const query = `select r.id from runs r
    join sessions s on s.id=r.session_id and s.conversation_id=r.conversation_id
    join conversations c on c.id=r.conversation_id and c.active_session_id=s.id
    join agents a on a.id=r.agent_id
    where r.session_id=? and r.agent_id=? and r.runtime=? and r.host_id is ? and s.host_id is r.host_id
      and s.status='active' and c.status='active' and c.deleted_at is null and a.state='active'`;
  const owner = k.db.conn.prepare(
    query + " and r.id=? and r.status in ('running','waiting_approval','waiting_input')",
  );
  const startup = k.db.conn.prepare(query + " and r.status='running' limit 2").pluck();
  const params = [sessionId, agentId, runtimeKindOf(start), hostId];
  const enabled = () => !start.signal.aborted && !d.m3.safety.killSwitch.isEngaged();
  const tools = (runId: string) =>
    registry.modelDefinitions({
      runId,
      sessionId,
      agentId,
      visible: guardrails.visibleClasses(runId),
      tainted: taint.state(sessionId) === 'tainted',
      contextWindow: null,
    });
  return {
    startup() {
      if (!enabled()) return null;
      const rows = startup.all(...params);
      const id = rows[0];
      return rows.length === 1 && typeof id === 'string' ? { start, tools: tools(id) } : null;
    },
    active(turn: ExternalTurn, pid: number) {
      try {
        return (
          enabled() &&
          !turn.signal.aborted &&
          !!owner.get(...params, turn.runId) &&
          d.active(start, turn, pid)
        );
      } catch {
        return false;
      }
    },
    tools,
    classes(runId: string, name: string) {
      try {
        return registry.view(name, { agentId, sessionId, runId }).effectiveClasses;
      } catch {
        return undefined;
      }
    },
  };
}

export type RuntimeAccess = ReturnType<typeof runtimeAccess>;
