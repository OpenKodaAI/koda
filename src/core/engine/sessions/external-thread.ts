import type { Id } from '@koda/contracts/ids';
import { CONVERSATION_LIMITS } from '@koda/contracts/entities/conversation';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { EnqueueInput } from '../queue/check-run';
import type { EngineCtx } from '../runs/context';
import type { RunAgent } from '../runs/ports';
import { bridgeThread, type ExternalDelivery } from './delivery-input';

export function refuseThread(): never {
  throw new KodaError('run.external_session_required');
}

export function requireAccount(tx: WriteTx, accountId: string, agentId?: string) {
  const active = tx.conn
    .prepare(
      `select 1 from integration_accounts a
 join integration_account_agents m on m.account_id=a.id
 where a.id=? and a.status='connected' and (? is null or m.agent_id=?)`,
    )
    .get(accountId, agentId ?? null, agentId ?? null);
  if (!active) refuseThread();
}

function shape(input: ExternalDelivery) {
  if (input.kind === 'bridge') return { origin: 'bridge', kind: 'dm', automationId: null } as const;
  const { automationId } = input;
  const origin = automationId.startsWith('rtn_') ? 'routine' : 'automation';
  return { origin, kind: 'session', automationId } as const;
}

/** The key keeps a tail, so no message can continue the conversation (L18 §5.14 rule 9). */
const CLOSE = `update conversations
  set external_thread_key = external_thread_key || ':closed:' || id where id = ?`;

/** The conversation of this thread, or null before its first delivery. */
export function findThread(
  tx: WriteTx,
  input: ExternalDelivery,
  key: string,
  agent: RunAgent,
  source: 'owner' | 'external',
): Id<'cnv'> | null {
  const { origin, kind } = shape(input);
  const row = tx.conn
    .prepare(
      `select id,origin,kind,hidden,lead_agent_id,deleted_at from conversations where external_thread_key=?`,
    )
    .get(key) as
    | {
        id: Id<'cnv'>;
        origin: string;
        kind: string;
        hidden: number;
        lead_agent_id: string | null;
        deleted_at: number | null;
      }
    | undefined;
  if (input.conversationId !== undefined && input.conversationId !== row?.id) refuseThread();
  if (row && row.deleted_at !== null) {
    // The person deleted the conversation, not the thread: what comes next starts a new one.
    tx.conn.prepare(CLOSE).run(row.id);
    return null;
  }
  if (row) {
    if (
      row.origin !== origin ||
      row.kind !== kind ||
      row.hidden !== 1 ||
      row.lead_agent_id !== agent.id
    )
      refuseThread();
    // A changed pairing cannot inherit an earlier owner's history, even after /clear.
    const prior = tx.conn
      .prepare(
        'select instruction_source,thread_key from engine_external_deliveries where conversation_id=? limit 1',
      )
      .get(row.id) as { instruction_source: string; thread_key: string } | undefined;
    if (prior && (prior.instruction_source !== source || prior.thread_key !== key)) refuseThread();
    return row.id;
  }
  return null;
}

/**
 * Ends the threads of a bridge sender: the conversation stays, archived, and a later pairing starts
 * a new one. The key keeps a tail, so that no desktop message can continue it (L18 §5.14 rule 9).
 */
export function closeThreads(
  ctx: EngineCtx,
  tx: WriteTx,
  match: { accountId: string; senderId?: string; chatId?: string },
): Id<'cnv'>[] {
  const rows = tx.conn
    .prepare(
      `select id, kind, external_thread_key as key from conversations
        where origin = 'bridge' and external_thread_key >= ? and external_thread_key < ?`,
    )
    .all(`${match.accountId}:`, `${match.accountId};`) as {
    id: Id<'cnv'>;
    kind: string;
    key: string;
  }[];
  const closed: Id<'cnv'>[] = [];
  const now = ctx.clock.now();
  for (const { id, kind, key } of rows) {
    const thread = bridgeThread(key);
    if (!thread) continue;
    if (match.senderId !== undefined && match.senderId !== thread.senderId) continue;
    if (match.chatId !== undefined && match.chatId !== thread.chatId) continue;
    tx.conn
      .prepare(
        `update conversations set external_thread_key = external_thread_key || ':closed:' || id,
           status = 'archived', archived_at = ?, rev = rev + 1, updated_at = ? where id = ?`,
      )
      .run(now, now, id);
    ctx.record(tx, 'conversation.archived', { conversationId: id, kind }, 'system', {
      kind: 'conversation',
      id,
    });
    closed.push(id);
  }
  return closed;
}

type ChosenModel = NonNullable<NonNullable<EnqueueInput['delivery']>['model']>;

/** An automation may choose another model than its agent's (L18 §2.1), also between two deliveries. */
export function chosenModel(tx: WriteTx, input: ExternalDelivery): ChosenModel | undefined {
  if (input.kind === 'bridge') return undefined;
  return tx.conn
    .prepare(
      `select m.id as modelId, m.connection_id as connectionId
         from automations a join models m on m.id = a.model_id where a.id = ?`,
    )
    .get(input.automationId) as ChosenModel | undefined;
}

/** Where the runs of an automation work (L18 §2.1). A bridge has its agents on this computer. */
export function hostOf(tx: WriteTx, input: ExternalDelivery): string | null {
  if (input.kind === 'bridge') return null;
  const host = tx.conn.prepare('select host_id from automations where id = ?').pluck();
  return (host.get(input.automationId) as string | null | undefined) ?? null;
}

/** The thread keeps it for what follows in it without a delivery, such as a retry. */
export function keepModel(
  tx: WriteTx,
  id: string,
  input: ExternalDelivery,
  model: ChosenModel | undefined,
): void {
  if (input.kind === 'bridge') return;
  tx.conn
    .prepare('update conversations set model_id = ?, provider_connection_id = ? where id = ?')
    .run(model?.modelId ?? null, model?.connectionId ?? null, id);
}

export function createThread(
  ctx: EngineCtx,
  tx: WriteTx,
  input: ExternalDelivery,
  { id, key, agent }: { id: Id<'cnv'>; key: string; agent: RunAgent },
): void {
  const { origin, kind, automationId } = shape(input);
  const now = ctx.clock.now();
  const title = agent.name.slice(0, CONVERSATION_LIMITS.titleMax);
  tx.conn
    .prepare(
      `insert into conversations (id,kind,title,title_source,lead_agent_id,origin,hidden,external_thread_key,automation_id,created_at,updated_at,host_id)
 values (?,?,?,'derived',?,?,1,?,?,?,?,(select host_id from automations where id=?))`,
    )
    .run(id, kind, title, agent.id, origin, key, automationId, now, now, automationId);
  keepModel(tx, id, input, chosenModel(tx, input));
  ctx.record(tx, 'conversation.created', { conversationId: id, kind }, 'system', {
    kind: 'conversation',
    id,
  });
}
