import type { MessageEntity, MessagesPage } from '@koda/contracts/entities/message';
import { fail, optionalKey, result, str } from '../kernel';
import type { ConversationLog, StoredMessage } from '../simulator/sessions';
import { scrubMessage } from '../simulator/session-replay';
import { transcript } from './history';
import type { MockContext, MockHandlers } from './types';

const PAGE = 50;

function asOf(log: ConversationLog): MessagesPage['asOf'] {
  return { sessionId: log.sessionId, seq: log.events.length };
}

function int(value: unknown, fallback: number, max: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? Math.min(value, max)
    : fallback;
}

/** `messages.list`: the newest `limit` messages below `before`, oldest first (L06 §3.1). */
function list(input: Record<string, unknown>, ctx: MockContext): MessagesPage {
  const log = ctx.sim.sessions.log(str(input, 'conversationId'));
  const before = typeof input.before === 'number' ? input.before : Infinity;
  const limit = int(input.limit, PAGE, 100) || PAGE;
  const sessions = transcript(log, input.sessionId);
  const older = log.messages.filter(
    (row) => row.ord < before && sessions.has(row.sessionId) && row.message.status !== 'superseded',
  );
  const page = older.slice(-limit);
  const first = page[0];
  // What waits for a host stands after everything that is stored (L24b §5.25).
  const pending = before === Infinity ? ctx.sim.mirrors.pending(log.conversationId) : [];
  return {
    items: [...page.map((row) => row.message), ...pending],
    nextCursor: first && older.length > page.length ? first.ord : null,
    asOf: asOf(log),
  };
}

/** `messages.around`: a deep link's message with up to `before`/`after` neighbours. */
function around(input: Record<string, unknown>, ctx: MockContext): MessagesPage {
  const log = ctx.sim.sessions.log(str(input, 'conversationId'));
  const id = str(input, 'messageId');
  const target = log.messages.find((row) => row.message.id === id);
  if (!target) fail('message.not_found', id);
  const sessions = transcript(log);
  const scope = sessions.has(target.sessionId) ? sessions : new Set([target.sessionId]);
  const active = log.messages.filter(
    (row) => scope.has(row.sessionId) && (row === target || row.message.status !== 'superseded'),
  );
  const index = active.indexOf(target);
  const start = Math.max(0, index - int(input.before, 20, 50));
  const page = active.slice(start, index + 1 + int(input.after, 20, 50));
  const first = page[0];
  return {
    items: page.map((row) => row.message),
    nextCursor: first && start > 0 ? first.ord : null,
    asOf: asOf(log),
  };
}

export function textOf(row: StoredMessage): string {
  return row.message.blocks
    .map((block) => (block.type === 'text' ? block.markdown : ''))
    .join('\n');
}

/** `messages.search`: a case-insensitive substring match standing in for L25's FTS. */
function search(input: Record<string, unknown>, ctx: MockContext) {
  const log = ctx.sim.sessions.log(str(input, 'conversationId'));
  const q = str(input, 'q').toLowerCase();
  const items = log.messages.flatMap((row) => {
    if (row.message.status === 'superseded') return [];
    const text = textOf(row);
    const at = text.toLowerCase().indexOf(q);
    if (at < 0) return [];
    const start = Math.max(0, at - 40);
    const snippet = text.slice(start, start + 200);
    return [
      {
        messageId: row.message.id,
        ord: row.ord,
        author: row.message.author,
        snippet,
        ranges: [[at - start, Math.min(snippet.length, at - start + q.length)]],
      },
    ];
  });
  return { items: items.slice(0, 100), nextCursor: null };
}

function react(input: Record<string, unknown>, ctx: MockContext) {
  const { log, stored } = ctx.sim.sessions.find(str(input, 'messageId'));
  ctx.sim.mirrors.requireLink(log.conversationId);
  const emoji = str(input, 'emoji');
  const on = input.on === true;
  const reactions = (stored.message.reactions ?? []).filter((row) => row.emoji !== emoji);
  const current = stored.message.reactions?.find((row) => row.emoji === emoji);
  const others = (current?.count ?? 0) - (current?.mine ? 1 : 0);
  const count = others + (on ? 1 : 0);
  const next = count > 0 ? [...reactions, { emoji, count, mine: on }] : reactions;
  stored.message = { ...stored.message, reactions: next };
  ctx.sim.sessions.append(
    log,
    'reaction.set',
    { messageId: stored.message.id, emoji, actor: 'local-desktop', on },
    null,
  );
  return result(next, ctx.sim.sessions.touch(log));
}

function remove(input: Record<string, unknown>, ctx: MockContext) {
  if (ctx.sim.mirrors.remove({ messageId: str(input, 'messageId') }))
    return result({ ok: true as const }, ctx.kernel.head);
  const { log, stored } = ctx.sim.sessions.find(str(input, 'messageId'));
  if (stored.message.status === 'streaming') fail('message.not_deletable', stored.message.id);
  const { reactions: _reactions, ...rest } = stored.message;
  const deleted: MessageEntity = { ...rest, blocks: [], status: 'deleted' };
  stored.message = deleted;
  scrubMessage(log, stored);
  ctx.sim.sessions.append(
    log,
    'message.deleted',
    { messageId: deleted.id },
    null,
    stored.sessionId,
  );
  return result({ ok: true as const }, ctx.sim.sessions.touch(log));
}

export const messageHandlers: MockHandlers = {
  'messages.list': list,
  'messages.around': around,
  'messages.search': search,
  'messages.versions': (input, ctx) => {
    const id = str(input, 'messageId');
    const { log, stored } = ctx.sim.sessions.find(id);
    const root = stored.message.versionOf ?? stored.message.id;
    return log.messages
      .filter(({ message }) => message.id === root || message.versionOf === root)
      .slice(0, 50)
      .map((row) => row.message);
  },
  'messages.react': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'messages.react', () => react(input, ctx)),
  'messages.delete': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'messages.delete', () => remove(input, ctx)),
};
