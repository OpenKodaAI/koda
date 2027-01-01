import { SEARCH_TITLE_MAX } from '@koda/contracts/lib/pull-query';
import { MESSAGE_MATCH_MAX, SEARCH_HOME_MAX } from '../../limits';
import { wordPrefixMatch } from '@koda/contracts/lib/fuzzy';
import type { NeedsYouItem } from '@koda/contracts/entities/inbox';
import { str } from '../kernel';
import { paginate } from './lists';
import { needsYou } from '../inbox/needs-you';
import { textOf } from './messages';
import { excerpt } from './search-excerpts';
import type { MockContext, MockHandlers } from './types';

/** `search.inConversation` and `search.home` of the mock Core (L25 §3.1). */

function inConversation(input: Record<string, unknown>, ctx: MockContext) {
  const query = str(input, 'q');
  const { id } = ctx.state.conversation(str(input, 'conversationId'));
  const rows = ctx.sim.sessions
    .log(id)
    .messages.filter(({ message }) => !['deleted', 'superseded'].includes(message.status ?? ''))
    .flatMap((stored) => {
      const body = textOf(stored);
      if (!body || wordPrefixMatch(query, body) === null) return [];
      const found: { snippet?: string; snippetRanges?: [number, number][] } = excerpt(
        body,
        query,
        false,
      );
      const { snippet = '', snippetRanges = [] } = found;
      const { id: messageId, createdAt: at } = stored.message;
      return [{ messageId, snippet, ranges: snippetRanges, at }];
    })
    .sort((a, b) => b.at.localeCompare(a.at) || b.messageId.localeCompare(a.messageId));
  return paginate(rows, input, 50, MESSAGE_MATCH_MAX);
}

/** What a row is about: its task, else its conversation, else its agent. */
function subjectOf(ctx: MockContext, row: NeedsYouItem) {
  const task = row.taskId ? ctx.state.work.find(row.taskId)?.task : undefined;
  if (task) return { kind: 'task', entityId: task.id, title: task.title };
  const chat = row.conversationId ? ctx.state.conversations.get(row.conversationId) : undefined;
  if (chat && !chat.hidden)
    return {
      kind: 'conversation',
      entityId: chat.id,
      title: chat.kind === 'channel' ? `#${chat.title}` : chat.title,
    };
  const agent = ctx.state.agents.find(({ id }) => id === row.agentId);
  return agent && { kind: 'agent', entityId: agent.id, title: agent.name };
}

function home(ctx: MockContext) {
  const expiry = ({ expiresAt }: NeedsYouItem) =>
    expiresAt === null ? Number.MAX_VALUE : Date.parse(expiresAt);
  const hits = new Map<string, object>();
  const rows = needsYou(ctx).sort(
    (a, b) => expiry(a) - expiry(b) || a.pendingSince.localeCompare(b.pendingSince),
  );
  for (const row of rows) {
    const subject = subjectOf(ctx, row);
    if (!subject || hits.size === SEARCH_HOME_MAX) continue;
    const id = `${subject.kind}:${subject.entityId}`;
    if (hits.has(id)) continue;
    hits.set(id, {
      ...subject,
      id,
      title: subject.title.slice(0, SEARCH_TITLE_MAX),
      subtitle: row.title,
      ranges: [],
      at: row.pendingSince,
      href: row.href,
      score: SEARCH_HOME_MAX - hits.size,
    });
  }
  return { needsYou: [...hits.values()] };
}

export const messageSearchHandlers: MockHandlers = {
  'search.inConversation': inConversation,
  'search.home': (_input, ctx) => home(ctx),
};
