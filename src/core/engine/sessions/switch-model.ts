import { parseEventPayload } from '@koda/contracts/events';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import { RuntimeKindSchema, type RuntimeKind } from '@koda/contracts/entities/runtime';
import type { WriteTx } from '../../db';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import { appendMessage, nextOrd } from '../messages/append';
import type { EngineCtx } from '../runs/context';
import type { RunTransitions } from '../runs/ports';
import { modelNames } from '../runner/model-names';
import { capForPrincipal } from '../queue/check-run';
import { livesOnHost } from '../mirror/open';
import { requireConversation } from './maintenance';
import { activeSession, ensureActive } from './sessions';

/**
 * L06 §5.8 changes the conversation's model for the next run. The `model.switched` and a `model-switched` notice go into the
 * active session, runs held on `usage-limit` are requeued (row 30), and one bus
 * `conversation.updated { changed: ['model'] }` is emitted after commit (criterion 48).
 */

export interface SwitchModelInput {
  id: string;
  modelId: string;
  providerConnectionId: string;
  effort?: string | undefined;
}

interface Change {
  from: RuntimeKind;
  to: RuntimeKind;
  tx?: WriteTx;
}
function switchOwner(ctx: EngineCtx, tx: Pick<WriteTx, 'conn'>, id: string) {
  requireConversation(tx, id);
  const row = tx.conn
    .prepare(
      `select c.kind, c.lead_agent_id, c.model_id, c.origin,c.permission_mode,c.external_thread_key,c.provider_connection_id from conversations c where c.id = ?`,
    )
    .get(id) as {
    kind: string;
    provider_connection_id: string | null;
    permission_mode: string | null;
    external_thread_key: string | null;
    lead_agent_id: string | null;
    model_id: string | null;
    origin: string;
  };
  if (row.origin === 'import') throw new KodaError('conversation.read_only');
  const lead = row.lead_agent_id ? ctx.agents.get(row.lead_agent_id) : undefined;
  return { row, lead };
}

type Owner = ReturnType<typeof switchOwner>;

function switchBoundary(
  ctx: EngineCtx,
  cli: NonNullable<EngineCtx['cli']>,
  { row: c, lead: agent }: Owner,
  input: SwitchModelInput,
) {
  if (!agent) return;
  const current = activeSession(ctx.db, input.id);
  const { conn } = ctx.db;
  const choice = { sessionId: current?.id ?? null, agentId: agent.id };
  const to = cli.kind({
    ...choice,
    modelId: input.modelId,
    connectionId: input.providerConnectionId,
  });
  const previous = current
    ? (conn
        .prepare(
          'select runtime,model_id,provider_connection_id from runs where session_id=? and agent_id=? and started_at is not null order by queue_ord desc limit 1',
        )
        .get(current.id, agent.id) as
        { runtime: string; model_id: string; provider_connection_id: string } | undefined)
    : undefined;
  const modelId = previous?.model_id ?? c.model_id ?? agent.modelId;
  const connectionId =
    previous?.provider_connection_id ?? c.provider_connection_id ?? agent.providerConnectionId;
  const from = previous
    ? RuntimeKindSchema.parse(previous.runtime)
    : modelId && connectionId
      ? cli.kind({ ...choice, modelId, connectionId })
      : to;
  const changed = cli.requiresTransfer(
    choice,
    { runtime: from, modelId, connection: connectionId },
    { runtime: to, modelId: input.modelId, connection: input.providerConnectionId },
  );
  return { current, agent, from, to, modelId, changed };
}

function verifySwitch(
  ctx: EngineCtx,
  tx: WriteTx,
  { row, lead }: Owner,
  input: SwitchModelInput,
  principal: Principal,
  sessionId: string,
  change?: Change,
) {
  if (change?.tx && ctx.cli && lead && change.to !== 'native') {
    const unattended = row.external_thread_key !== null;
    const external =
      unattended &&
      tx.conn
        .prepare(
          'select instruction_source from engine_external_deliveries where conversation_id=? limit 1',
        )
        .pluck()
        .get(input.id) !== 'owner';
    const mode = capForPrincipal(
      PermissionModeSchema.parse(row.permission_mode ?? lead.permissionMode),
      principal,
    );
    const runtime = ctx.cli.intake({
      sessionId,
      conversationId: input.id,
      agentId: lead.id,
      modelId: input.modelId,
      connectionId: input.providerConnectionId,
      mode: external && mode !== 'plan' ? 'ask' : mode,
      unattended,
      external,
      device: principal.startsWith('device:'),
    });
    if (runtime !== change.to) throw new KodaError('runtime.ack_stale');
  }
}

function requeueHeld(
  tx: WriteTx,
  transitions: RunTransitions,
  input: SwitchModelInput,
  sessionId: string,
  principal: Principal,
  runtime: RuntimeKind,
) {
  const held = tx.conn
    .prepare(
      "select id from runs where conversation_id = ? and status = 'held' and hold_reason = 'usage-limit'",
    )
    .pluck()
    .all(input.id) as string[];
  for (const runId of held) {
    tx.conn
      .prepare(
        'update runs set model_id = ?, provider_connection_id = ?,runtime=?,session_id=? where id = ?',
      )
      .run(input.modelId, input.providerConnectionId, runtime, sessionId, runId);
    transitions.apply(runId, 'model_switched', principal, {}, tx);
  }
}

export function prepareSwitch<T>(
  ctx: EngineCtx,
  input: SwitchModelInput,
  principal: Principal,
  commit: (change?: Change) => T,
) {
  const cli = ctx.cli;
  if (ctx.models && !ctx.models.isAvailable(input.modelId, input.providerConnectionId))
    return commit();
  if (livesOnHost(ctx, input.id)) return commit();
  if (!cli)
    return ctx.compactions
      ? ctx.compactions.prepareSwitch(input.id, input.modelId).then(() => commit())
      : commit();
  const owner = switchOwner(ctx, ctx.db, input.id);
  const candidate = switchBoundary(ctx, cli, owner, input);
  if (!candidate) return commit();
  const { current, agent, from, to, modelId, changed } = candidate;
  if (!current || !modelId || !changed) {
    const apply = () => commit({ from, to });
    return ctx.compactions && from === 'native' && to === 'native'
      ? ctx.compactions.prepareSwitch(input.id, input.modelId).then(apply)
      : apply();
  }
  if (ctx.killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
  const busy = ctx.db.conn
    .prepare(
      `select 1 from runs where session_id=? and (status in ('running','waiting_input','waiting_approval','queued','paused','interrupted')
    or (status='held' and hold_reason<>'usage-limit'))`,
    )
    .get(current.id);
  // The active run keeps its thread until its last event. The next dispatch observes the boundary.
  if (busy) return commit({ from, to });
  return cli.transfer(
    { sessionId: current.id, conversationId: input.id, modelId, agentId: agent.id, principal },
    (tx) => commit({ from, to, tx }),
  );
}

function announce(ctx: EngineCtx, tx: WriteTx, conversationId: string, kind: string) {
  const payload = parseEventPayload('conversation.updated', {
    conversationId,
    kind,
    changed: ['model'],
  });
  if (!payload.success)
    throw new KodaError('core.internal', { detail: 'invalid conversation.updated payload' });
  tx.afterCommit(() => ctx.bus.emit('conversation.updated', payload.data));
}

export function switchModel(
  ctx: EngineCtx,
  transitions: RunTransitions,
  input: SwitchModelInput,
  principal: Principal,
  change?: Change,
) {
  if (ctx.models && !ctx.models.isAvailable(input.modelId, input.providerConnectionId)) {
    throw new KodaError('model.unavailable', { params: { modelId: input.modelId } });
  }
  return ctx.inTx(change?.tx, (tx) => {
    const owner = switchOwner(ctx, tx, input.id);
    const { row, lead } = owner;
    const from = row.model_id ?? lead?.modelId ?? input.modelId;
    tx.conn
      .prepare(
        `update conversations set model_id = ?, provider_connection_id = ?,
           effort = coalesce(?, effort), rev = rev + 1, updated_at = ? where id = ?`,
      )
      .run(
        input.modelId,
        input.providerConnectionId,
        input.effort ?? null,
        ctx.clock.now(),
        input.id,
      );
    // Its log and its runs are the host's: the next bundle says the model (L24b §5.24).
    if (livesOnHost(ctx, input.id)) {
      announce(ctx, tx, input.id, row.kind);
      return { handoff: false, changeSeq: ctx.touch(tx, input.id) };
    }
    const session = ensureActive(ctx, tx, input.id, principal);
    verifySwitch(ctx, tx, owner, input, principal, session.id, change);
    ctx.compactions?.switched?.(tx, session.id);
    ctx.log.append(tx, session.id, {
      type: 'model.switched',
      principal,
      payload: {
        from: { modelId: from, runtime: change?.from ?? 'native' },
        to: { modelId: input.modelId, runtime: change?.to ?? 'native' },
        handoff: !!change?.tx,
      },
    });
    // Without a model of before, the note says only the new one.
    const names = modelNames(tx, input.modelId, ...(from && from !== input.modelId ? [from] : []));
    const [model = input.modelId, before] = names;
    appendMessage(
      ctx.log,
      tx,
      session.id,
      {
        messageId: ctx.ids.next('msg'),
        ord: nextOrd(tx, input.id),
        author: { kind: 'system' },
        blocks: [],
        notice: {
          kind: 'run',
          key: 'run.notice.model_switched',
          params: { model, ...(before ? { from: before } : {}) },
        },
      },
      principal,
    );
    requeueHeld(tx, transitions, input, session.id, principal, change?.to ?? 'native');
    announce(ctx, tx, input.id, row.kind);
    return { handoff: !!change?.tx, changeSeq: ctx.touch(tx, input.id) };
  });
}
