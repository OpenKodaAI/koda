import type { Agent, AgentSummary } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { fail } from '../kernel';
import type { MockContext } from './types';

export interface MockPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** Offset cursors (`"o:<n>"`), opaque to the client like the Core's keyset cursors. */
export function paginate<T>(
  rows: T[],
  input: Record<string, unknown>,
  defaultLimit: number,
  max: number,
): MockPage<T> {
  const limit = typeof input.limit === 'number' ? input.limit : defaultLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) fail('rpc.invalid_input', 'limit');
  let offset = 0;
  if (input.cursor !== undefined) {
    const match = typeof input.cursor === 'string' ? /^o:(\d+)$/.exec(input.cursor) : null;
    if (!match) fail('rpc.invalid_input', 'cursor');
    offset = Number(match[1]);
  }
  const items = rows.slice(offset, offset + limit);
  const next = offset + items.length;
  return { items, nextCursor: next < rows.length ? `o:${next}` : null };
}

export function toSummary(agent: Agent): AgentSummary {
  const {
    instructions: _instructions,
    instructionsVersion: _version,
    recentActivity: _activity,
    ...summary
  } = agent;
  return summary;
}

/** `agents.list`: `active` = active and paused, in sidebar order; `archived` = the rest. */
export function agentPage(
  ctx: MockContext,
  input: Record<string, unknown>,
): MockPage<AgentSummary> {
  const wanted = input.state === 'archived' ? 'archived' : 'active';
  const rows = ctx.state.agents
    .filter((agent) =>
      wanted === 'archived' ? agent.state === 'archived' : agent.state !== 'archived',
    )
    .map((agent) => toSummary(ctx.state.withModelStatus(agent)));
  return paginate(rows, input, 200, 200);
}

/** `conversations.list`: pinned first, then the most recent activity (L06 §3.1). */
export function conversationPage(
  ctx: MockContext,
  input: Record<string, unknown>,
): MockPage<Conversation> {
  const rows = [...ctx.state.conversations.values()]
    .filter((row) => input.status === undefined || row.status === input.status)
    .filter((row) => input.kind === undefined || row.kind === input.kind)
    .filter((row) => input.includeHidden === true || !row.hidden)
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const at = (row: Conversation): string => row.lastMessageAt ?? row.updatedAt;
      return at(b).localeCompare(at(a));
    });
  return paginate(rows, input, 50, 100);
}
