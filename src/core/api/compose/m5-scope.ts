import { bridgeThread } from '../../engine';
import type { Db } from '../../db';
import type { RunFactsSource, RunPolicyFacts } from '../../guardrails';
import type { DefinitionDeps } from './m5-operations';

/**
 * The tools of MCP servers for a run. One that works on an SSH host has them too: this Core runs its
 * loop, and calls the server on the computer that the settings of the server name (R4849).
 */
export function toolScope(db: Db, runs: RunFactsSource): DefinitionDeps['scope'] {
  const delivery = db.conn
    .prepare(
      `SELECT c.external_thread_key FROM runs r
     JOIN sessions s ON s.id=r.session_id AND s.conversation_id=r.conversation_id
     JOIN conversations c ON c.id=r.conversation_id AND c.lead_agent_id=r.agent_id
     JOIN engine_external_deliveries d ON d.conversation_id=c.id AND d.run_id=r.id
       AND d.thread_key=c.external_thread_key AND d.instruction_source=r.instruction_source
     WHERE r.id=? AND r.trigger='channel' AND r.initiating_principal='system'
       AND c.origin='bridge' AND c.hidden=1 AND c.kind='dm' AND c.deleted_at IS NULL
       AND c.active_session_id=s.id AND s.status='active' LIMIT 2`,
    )
    .pluck();
  const localSession = db.conn
    .prepare(
      'SELECT c.external_thread_key IS NULL FROM sessions s JOIN conversations c ON c.id=s.conversation_id WHERE s.id=?',
    )
    .pluck();
  function belongsTo(
    facts: RunPolicyFacts | null,
    agentId: string,
    sessionId?: string,
  ): facts is RunPolicyFacts {
    return !!facts && facts.agentId === agentId && (!sessionId || sessionId === facts.sessionId);
  }

  return ({ agentId, runId, sessionId }) => {
    if (!runId) {
      if (!sessionId) return { agentId };
      const facts = runs.forSession(sessionId);
      if (!belongsTo(facts, agentId, sessionId)) return null;
      if (facts.instructionSource === 'external' || !localSession.get(sessionId)) return null;
      return { agentId };
    }
    return scopeForRun(agentId, runId, sessionId);
  };

  function scopeForRun(agentId: string, runId: string, sessionId?: string) {
    const facts = runs.forRun(runId);
    if (!belongsTo(facts, agentId, sessionId)) return null;
    if (facts.instructionSource !== 'external') return { agentId };
    const keys = delivery.all(runId);
    if (keys.length !== 1 || typeof keys[0] !== 'string') return null;
    const parsed = bridgeThread(keys[0]);
    return parsed ? { agentId, deliveringAccountId: parsed.accountId } : null;
  }
}
