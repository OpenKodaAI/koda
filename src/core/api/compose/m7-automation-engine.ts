import type { Id } from '@koda/contracts/ids';
import { isKodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { ConversationsModule, EngineRuns } from '../../engine';
import type { Providers } from '../../providers';
import type { AutomationEngine, RunFacts, RunRequest, RunStarted } from '../../work/automations';
import type { Outsiders } from './m7-outsiders';
import type { Kernel } from './types';

/** The engine as automations use it (L18 §5.8, L06 §5.3 rule 9). */

interface RunRow {
  status: RunFacts['status'];
  hold_reason: string | null;
  since: number;
  error_code: string | null;
  error_params: string | null;
  tainted: number;
}

const RUN = `select r.status, r.hold_reason, 
    case r.status when 'interrupted' then coalesce(r.interrupted_at, r.updated_at)
      else coalesce(r.held_since, r.updated_at) end as since,
    r.error_code, r.error_params, exists (
      select 1 from session_taint t where t.session_id = r.session_id and t.state != 'clean'
    ) as tainted
  from runs r where r.id = ?`;

/** The last thing the agent said in the run. */
const FINAL = `select id, blocks from messages
  where run_id = ? and author_kind = 'agent' and status = 'complete' order by ord desc limit 1`;

/** Conversations of automations that no longer exist. Their runs have to end first. */
const ORPHANS = `select id from conversations c
  where c.hidden = 1 and c.origin in ('automation', 'routine') and c.automation_id is null
    and c.deleted_at is null`;

/** Local providers and command-line agents answer within this time of a start. */
const FIRST_ANSWER = 2 * 60_000;

/** Runs whose automation run ended without them: the Core stopped before it could stop them. */
const LEFT = `select r.id from runs r left join automation_runs a on a.id = r.automation_run_id
  where r.automation_run_id is not null and (a.id is null or a.ended_at is not null)
    and r.status not in ('completed', 'failed', 'cancelled')`;

const provenance = (request: RunRequest) => ({
  trigger: request.trigger,
  purpose: 'chat' as const,
  principal: request.principal,
  unattended: true,
  instructionSource: request.instructionSource,
  modeCap: request.modeCap === null ? null : { mode: request.modeCap, from: 'origin' as const },
  chainDepth: request.chainDepth,
  depth: 0,
  parentRunId: null,
  rootRunId: null,
  retryOfRunId: null,
  taskId: null,
  automationRunId: request.automationRunId,
  lenderRunId: null,
});

function textOf(blocks: string): string {
  const parsed = JSON.parse(blocks) as { type: string; markdown?: string }[];
  return parsed
    .flatMap((block) => (block.type === 'text' && block.markdown ? [block.markdown] : []))
    .join('\n\n');
}

export function automationEngine(
  k: Kernel,
  deps: {
    conversations: ConversationsModule['service'];
    runs: EngineRuns;
    directory: Pick<Providers['directory'], 'model' | 'connection'>;
    locked(): boolean;
    outsiders: Outsiders;
  },
): AutomationEngine {
  const { conn } = k.db;
  const { conversations, runs } = deps;
  const startedAt = k.clock.now();
  const agentModel = conn.prepare('select model_id from agents where id = ?').pluck();
  const run = conn.prepare<[string], RunRow>(RUN);
  const final = conn.prepare<[string], { id: string; blocks: string }>(FINAL);

  function placeOf(tx: WriteTx, runId: string) {
    return tx.conn
      .prepare(
        'select session_id as sessionId, conversation_id as conversationId from runs where id = ?',
      )
      .get(runId) as { sessionId: string; conversationId: string };
  }

  return {
    ready(agentId, own) {
      if (!deps.locked() && k.clock.now() - startedAt >= FIRST_ANSWER) return true;
      const modelId = own ?? (agentModel.get(agentId) as string | null | undefined);
      const model = modelId ? deps.directory.model(modelId) : undefined;
      return !model || deps.directory.connection(model.connectionId)?.status === 'connected';
    },
    start(tx, request): RunStarted {
      const result = runs.work.start(tx, {
        ...provenance(request),
        agentId: request.agentId,
        conversationId: request.conversationId,
        session: 'fresh',
        taint: request.taint,
        message: { author: { kind: 'system' }, blocks: [{ type: 'text', markdown: request.text }] },
        idempotencyKey: `automation:${request.automationRunId}`,
      });
      if (result.status === 'refused') return result;
      const { runId, sessionId, conversationId } = result;
      return { status: 'started', runId, sessionId, conversationId };
    },
    startExternal(tx, request): RunStarted {
      try {
        const result = runs.external.deliver(
          {
            kind: 'automation',
            automationId: request.automationId as Id<'aut'>,
            automationRunId: request.automationRunId as Id<'arn'>,
            ...(request.threadId === null ? {} : { threadId: request.threadId }),
            principal: request.principal,
            chainDepth: request.chainDepth,
            deliveryId: request.automationRunId,
            text: request.text,
          },
          {
            resolve: () => ({
              agentId: request.agentId,
              owner: false,
              allowed: deps.outsiders.allowed(request.agentId),
            }),
          },
          tx,
        );
        if (result.status !== 'dropped')
          return { status: 'started', runId: result.runId, ...placeOf(tx, result.runId) };
        switch (result.reason) {
          case 'kill-switch':
            return { status: 'skipped', reason: 'kill-switch' };
          case 'audience':
            return {
              status: 'skipped',
              reason: 'audience',
              ...deps.outsiders.unacknowledged(request.agentId),
            };
          case 'agent-archived':
            return { status: 'refused', code: 'agent.archived' };
          case 'unpaired':
            return { status: 'refused', code: 'run.external_session_required' };
        }
      } catch (error) {
        if (!isKodaError(error) || error.code === 'core.internal') throw error;
        return { status: 'refused', code: error.code };
      }
    },
    facts(runId) {
      const row = run.get(runId);
      if (!row) return undefined;
      return {
        status: row.status,
        holdReason: row.hold_reason,
        since: row.since,
        tainted: row.tainted === 1,
        error:
          row.error_code === null
            ? null
            : ({
                code: row.error_code,
                ...(row.error_params === null
                  ? {}
                  : { params: JSON.parse(row.error_params) as Record<string, string | number> }),
              } as RunFacts['error']),
      };
    },
    final(runId) {
      const row = final.get(runId);
      return row ? { messageId: row.id, text: textOf(row.blocks) } : null;
    },
    stop: (runId, principal, tx) =>
      tx.afterCommit(() => void runs.service.stop({ runId }, principal)),
    open(tx, { automationId, agentId, name, hostId }) {
      return conversations.create(
        {
          kind: 'session',
          agentIds: [agentId],
          hidden: true,
          origin: automationId.startsWith('rtn_') ? 'routine' : 'automation',
          automationId,
          hostId,
          title: name,
        },
        tx,
      ).id;
    },
    setModel(tx, conversationId, modelId) {
      const connectionId =
        modelId === null ? null : (deps.directory.model(modelId)?.connectionId ?? null);
      tx.conn
        .prepare('update conversations set model_id = ?, provider_connection_id = ? where id = ?')
        .run(modelId, connectionId, conversationId);
    },
    dm: (tx, agentId) => conversations.openDm(agentId, tx).conversation.id,
    conversationOf: (sessionId) =>
      (conn.prepare('select conversation_id from sessions where id = ?').pluck().get(sessionId) as
        string | undefined) ?? null,
    canReceive: (conversationId) =>
      conn
        .prepare(
          `select 1 from conversations
            where id = ? and deleted_at is null and hidden = 0 and origin != 'import'`,
        )
        .get(conversationId) !== undefined,
    releaseThreads(tx, automationId) {
      tx.conn
        .prepare(
          `update conversations set external_thread_key = external_thread_key || ':closed:' || id
            where automation_id = ? and external_thread_key is not null
              and external_thread_key not like '%:closed:cnv_%'`,
        )
        .run(automationId);
    },
    sweep() {
      for (const runId of conn.prepare(LEFT).pluck().all() as string[])
        runs.service.stop({ runId }, 'system');
      for (const id of conn.prepare(ORPHANS).pluck().all() as string[]) {
        try {
          conversations.remove(id, 'system');
        } catch (error) {
          // A run that is still stopping. Its end sweeps again.
          if (!isKodaError(error) || error.code !== 'conversation.busy') throw error;
        }
      }
    },
    deliver(tx, { conversationId, agentId, runId, tainted, messageId }) {
      return runs.deliveries.post(tx, {
        conversationId,
        agentId,
        runId,
        taint: tainted ? 'tainted' : 'clean',
        content: { fromMessageId: messageId },
      });
    },
  };
}
