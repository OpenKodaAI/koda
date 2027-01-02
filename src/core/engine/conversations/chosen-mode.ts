import { PermissionModeSchema, type PermissionMode } from '@koda/contracts/entities/common';
import type { Db } from '../../db';

/** The mode that somebody chose for a chat, and the chat where they chose it. */
export interface ChosenMode {
  mode: PermissionMode;
  conversationId: string;
}

/** Work that starts work that starts work: no more steps back than this. */
const STEPS = 8;

/**
 * The mode chosen for the chat that an agent works in, or null when nobody chose one and the mode
 * of the agent counts (L09 §5.1). The hidden conversation of a worker has none of its own. What the
 * person chose in the chat that it works for holds there too, for an agent of that chat: to the
 * person it is the same agent in the same chat. Another agent keeps its own mode.
 */
export function chosenMode(
  conn: Db['conn'],
  conversationId: string,
  agentId: string,
): ChosenMode | null {
  const read = conn.prepare(
    `select c.permission_mode as mode, c.origin, c.parent_conversation_id as parent,
        (c.lead_agent_id = @agentId or exists (select 1 from conversation_members m
          where m.conversation_id = c.id and m.agent_id = @agentId)) as member
       from conversations c where c.id = @id`,
  );
  let id = conversationId;
  for (let step = 0; step < STEPS; step++) {
    const row = read.get({ id, agentId }) as
      | { mode: string | null; origin: string | null; parent: string | null; member: number | null }
      | undefined;
    if (!row || (step > 0 && row.member !== 1)) return null;
    // A value that this version does not know is the strictest that still works.
    if (row.mode !== null)
      return { mode: PermissionModeSchema.catch('ask').parse(row.mode), conversationId: id };
    if (row.origin !== 'worker' || row.parent === null) return null;
    id = row.parent;
  }
  return null;
}
