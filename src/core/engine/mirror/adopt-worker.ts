import { PermissionModeSchema } from '@koda/contracts/entities/common';
import type { WriteTx } from '../../db';
import { minMode } from '../../guardrails';
import { insertWorker } from '../channels/start';
import { openWorkerConversation } from '../channels/worker-conversation';
import { cut, requestOfRun } from '../channels/worker-rows';
import { WORKER_LIMITS } from '@koda/contracts/entities/workers';
import type { EngineCtx } from '../runs/context';
import { requireRun } from '../runs/rows';
import type { ChildRun } from './adopt';
import { mirrorFor } from './open';

/** More than these come from no Core that keeps to its own limits (L19 §5.6). */
const MOST_DEEP = 8;
const MOST_OF_ONE = 64;

export interface ChildWorker extends ChildRun {
  hostId: string;
  hostSessionId: string;
  /** Another agent, which this desktop gave to the host with an install, and its first model. */
  as?: { agentId: string; modelId: string };
}

/**
 * A worker that a run of a host began there while it could ask nobody (L24b §5.32). It works for
 * its caller and within its limits, as the caller's own agent or as one that came with an install,
 * so all that decides about it comes from the rows here. Undefined when it cannot be one.
 */
export function adoptWorker(ctx: EngineCtx, tx: WriteTx, child: ChildWorker): string | undefined {
  const { conn } = tx;
  const parent = requireRun(tx, child.parentRunId);
  const others = conn.prepare('select count(*) from workers where parent_run_id = ?').pluck();
  if (parent.depth >= MOST_DEEP || (others.get(parent.id) as number) >= MOST_OF_ONE) return;
  const callerMode = PermissionModeSchema.parse(parent.permission_mode);
  const modelId = child.as?.modelId ?? null;
  const agent = ctx.agents.get(child.as?.agentId ?? parent.agent_id);
  if (!agent) return;
  // The card in the log of its caller gives it a better one.
  const name = cut(agent.name, WORKER_LIMITS.nameMax);
  const conversationId = openWorkerConversation(ctx, tx, {
    ...{ origin: parent.conversation_id, name, agentId: agent.id },
  });
  const mirror = mirrorFor(ctx, tx, conversationId, 'system');
  if (!mirror) return;
  conn
    .prepare('update sessions set mirror_of = ? where id = ?')
    .run(child.hostSessionId, mirror.id);
  conn
    .prepare(
      `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
         initiating_principal, instruction_source, unattended, queue_ord, runtime, model_id,
         provider_connection_id, effort, permission_mode, mode_cap, mode_cap_from, parent_run_id,
         root_run_id, depth, chain_depth, purpose, queued_at, updated_at, host_id)
       select @runId, @sessionId, @conversationId, a.id, 'queued', 'delegate',
         'agent:' || p.agent_id, 'agent', p.unattended, 0, iif(@modelId is null, p.runtime, 'native'),
         coalesce(@modelId, p.model_id), coalesce(@connectionId, p.provider_connection_id),
         iif(@modelId is null, p.effort, a.effort), @mode, p.permission_mode, 'delegation', p.id, p.root_run_id, p.depth + 1, p.chain_depth,
         'sub-agent', @createdAt, @createdAt, p.host_id
         from runs p, agents a where p.id = @parentRunId and a.id = @agentId`,
    )
    .run({
      ...{ runId: child.runId, parentRunId: parent.id, createdAt: child.createdAt },
      ...{ sessionId: mirror.id, conversationId, agentId: agent.id },
      ...{ modelId, connectionId: modelId?.slice(0, modelId.indexOf(':')) ?? null },
      mode: child.as ? minMode(callerMode, agent.permissionMode) : callerMode,
    });
  ctx.taint.seed(parent.session_id, mirror.id, tx);
  ctx.taint.raise?.(mirror.id, 'tainted', `host:${child.hostId}`, tx);
  const run = requireRun(tx, child.runId);
  insertWorker(tx, {
    ...{ run_id: child.runId, worker_id: child.runId, session_id: mirror.id },
    ...{ conversation_id: parent.conversation_id, worker_conversation_id: conversationId },
    request_id: requestOfRun(tx, parent)?.id ?? null,
    ...{ parent_run_id: parent.id, root_run_id: parent.root_run_id, depth: parent.depth + 1 },
    ...{ origin: 'delegate', agent_id: child.as?.agentId ?? null, name, instruction: '' },
    ...{ provider_id: run.provider_connection_id, model_id: run.model_id },
    ...{ state: 'queued', summary: null, block_message_id: null, block_index: null },
    ...{ synthesize: 0, detached: 0, started_at: null, ended_at: null },
  });
  ctx.touch(tx, parent.conversation_id, agent.id);
  return mirror.id;
}
