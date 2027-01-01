import type { ComputerSessionView } from '@koda/contracts/entities/computer';
import {
  MessageBlockSchema,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';
import type { SessionRecords } from '../../computer';
import type { EngineRuns } from '../../engine';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

type Card = Extract<MessageBlockEntity, { type: 'computer' }>;

function cardOf(view: ComputerSessionView, lastFrame: string | undefined): Card {
  const { pausedBy, takeover, endReason } = view;
  return MessageBlockSchema.parse({
    type: 'computer',
    computerSessionId: view.id,
    kind: view.kind,
    state: view.state,
    agentId: view.agentId,
    ...(pausedBy ? { pausedBy } : {}),
    ...(takeover ? { takeover } : {}),
    ...(endReason ? { endReason } : {}),
    ...(lastFrame ? { lastFrame } : {}),
  }) as Card;
}

/**
 * The block of a session: one, in the reply that was open when the session started (R4826). It is
 * written in the transaction of the change it shows. A reply that was deleted or replaced takes no
 * update, and that never keeps a session from its next state.
 */
export function sessionCard(
  k: Pick<Kernel, 'db'>,
  deps: {
    engine: { writer: Pick<EngineRuns['writer'], 'appendIn' | 'updateIn'> };
    messageOf: RunnerArea['driver']['messageOf'];
  },
): SessionRecords['show'] {
  const { writer } = deps.engine;
  const placeOf = k.db.conn.prepare<
    [{ runId: string; id: string }],
    { message: string; idx: number; raw: string }
  >(
    `SELECT m.id message, b.key idx, b.value raw
       FROM messages m JOIN conversations c ON c.id = m.conversation_id, json_each(m.blocks) b
      WHERE m.run_id = @runId AND c.deleted_at IS NULL
        AND m.status NOT IN ('deleted', 'superseded')
        AND b.value ->> 'type' = 'computer' AND b.value ->> 'computerSessionId' = @id
      LIMIT 1`,
  );
  const open = k.db.conn
    .prepare<[string, string], number>(
      `SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE m.id = ? AND m.run_id = ? AND m.status = 'streaming' AND m.branch = 'current'
          AND c.deleted_at IS NULL`,
    )
    .pluck();

  return (tx, view, { started = false, lastFrame } = {}) => {
    if (started) {
      const message = deps.messageOf(view.runId);
      if (message && open.get(message, view.runId))
        writer.appendIn(tx, message, cardOf(view, undefined));
      return;
    }
    const place = placeOf.get({ runId: view.runId, id: view.id });
    if (!place) return;
    const before = MessageBlockSchema.parse(JSON.parse(place.raw)) as Card;
    const after = cardOf(view, lastFrame ?? before.lastFrame);
    if (JSON.stringify(after) === JSON.stringify(before)) return;
    writer.updateIn(tx, place.message, place.idx, after, 'computer.session');
  };
}
