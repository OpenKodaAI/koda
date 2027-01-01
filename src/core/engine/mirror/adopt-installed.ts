import type { InstructionSource } from '@koda/contracts/entities/session';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { openSession } from '../sessions/sessions';
import type { ChildRun } from './adopt';

/** A run that an installed automation began on a host (L24b §4.6 rule 5, §5.33.9). */
export interface InstalledRun extends Omit<ChildRun, 'parentRunId'> {
  automationId: string;
  agentId: string;
  /** The first model of the template that it was made from. */
  modelId: string;
  /** Whose words the run follows: of an outsider when a webhook is the request itself. */
  instructionSource: InstructionSource;
  hostId: string;
  hostSessionId: string;
  /** The mirror of that session, when an earlier run of the automation brought it. */
  sessionId?: string | undefined;
}

const ADD = `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
     initiating_principal, instruction_source, unattended, queue_ord, runtime, model_id,
     provider_connection_id, effort, permission_mode, root_run_id, depth, chain_depth, purpose,
     queued_at, updated_at, host_id)
   select @runId, @sessionId, @conversationId, @agentId, 'queued', @trigger, 'system',
     @instructionSource, 1,
     (select coalesce(max(queue_ord), -1) + 1 from runs where session_id = @sessionId), 'native',
     @modelId, @connectionId, a.effort, a.perm_mode, @runId, 0, u.chain_depth, 'automation',
     @createdAt, @createdAt, @hostId
     from agents a, automations u where a.id = @agentId and u.id = @automationId`;

/**
 * The conversation of such a run is hidden, like that of a run of the same automation here. Its
 * agent is one that this desktop gave to the install, and what the run may do is what the host does
 * with the policy of this desktop, so nothing of it is decided again here.
 */
export function adoptInstalled(ctx: EngineCtx, tx: WriteTx, run: InstalledRun): string | undefined {
  const { conn } = tx;
  const { automationId, agentId, hostId, modelId, runId, createdAt } = run;
  const automation = conn.prepare('select name from automations where id = ?').get(automationId) as
    { name: string } | undefined;
  if (!automation || !ctx.agents.get(agentId)) return;
  const trigger = automationId.startsWith('rtn_') ? 'routine' : 'automation';
  let { sessionId } = run;
  if (sessionId === undefined) {
    const id = ctx.ids.next('cnv');
    conn
      .prepare(
        `insert into conversations (id, kind, title, title_source, lead_agent_id, origin, hidden,
           automation_id, host_id, created_at, updated_at)
         values (?, 'session', ?, 'auto', ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(id, automation.name, agentId, trigger, automationId, hostId, createdAt, createdAt);
    ctx.record(tx, 'conversation.created', { conversationId: id, kind: 'session' }, 'system', {
      ...{ kind: 'conversation', id },
    });
    sessionId = openSession(ctx, tx, {
      ...{ conversationId: id, reason: 'new', seed: 'empty', principal: 'system' },
      mirrorOf: run.hostSessionId,
    });
  }
  const conversationId = conn
    .prepare('select conversation_id from sessions where id = ?')
    .pluck()
    .get(sessionId) as string;
  conn.prepare(ADD).run({
    ...{ runId, sessionId, conversationId, agentId, trigger, automationId, createdAt, hostId },
    instructionSource: run.instructionSource,
    ...{ modelId, connectionId: modelId.slice(0, modelId.indexOf(':')) },
  });
  ctx.touch(tx, conversationId, agentId);
  return sessionId;
}
