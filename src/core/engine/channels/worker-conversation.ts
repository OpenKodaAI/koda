import type { Id } from '@koda/contracts/ids';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';

const connectionOf = (modelId: string) => modelId.slice(0, modelId.indexOf(':'));

/** The hidden conversation of a worker (L19 §5.4), next to the one that shows its card. */
export function openWorkerConversation(
  ctx: EngineCtx,
  tx: WriteTx,
  input: {
    /** Where the card is. Its folder, its task and its host are the worker's too. */
    origin: string;
    name: string;
    agentId: string;
    model?: string | undefined;
    /** It runs on this computer, wherever its caller runs. */
    here?: boolean;
    /** One that is written already, with the models and the mode of its agent. */
    id?: Id<'cnv'> | undefined;
  },
): Id<'cnv'> {
  const conversationId = input.id ?? ctx.ids.next('cnv');
  const now = ctx.clock.now();
  tx.conn
    .prepare(
      `insert into conversations (id, kind, title, title_source, lead_agent_id, origin,
         parent_conversation_id, hidden, model_id, provider_connection_id, task_id, automation_id,
         host_id, created_at, updated_at)
       select ?, 'session', ?, 'auto', ?, 'worker', id, 1, ?, ?, task_id, automation_id,
         iif(?, null, host_id), ?, ?
         from conversations where id = ?
       on conflict (id) do update set title = excluded.title, title_source = excluded.title_source,
         origin = excluded.origin, parent_conversation_id = excluded.parent_conversation_id,
         hidden = excluded.hidden, task_id = excluded.task_id,
         automation_id = excluded.automation_id, host_id = excluded.host_id`,
    )
    .run(
      conversationId,
      input.name,
      input.agentId,
      input.model ?? null,
      input.model ? connectionOf(input.model) : null,
      input.here ? 1 : 0,
      now,
      now,
      input.origin,
    );
  ctx.record(tx, 'conversation.created', { conversationId, kind: 'session' }, 'system', {
    kind: 'conversation',
    id: conversationId,
  });
  return conversationId;
}
