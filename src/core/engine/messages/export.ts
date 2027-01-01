import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { KodaError, toIso } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { transcriptSessions } from '../sessions/transcript';
import type { MessageRow } from './rows';

/**
 * `conversations.export` (L06 §5.16): Markdown of the current branch of the transcript (no tool
 * output, no deleted or superseded messages), written through `ExportTarget`. Local-only (the
 * procedure's meta refuses remote principals).
 */

function blockMarkdown(block: MessageBlockEntity): string | null {
  if (block.type === 'text') return block.markdown;
  // Its words are a message key, which only the screen translates. An older block has a title.
  if (block.type === 'error' && !block.title) return null;
  if ('title' in block && typeof block.title === 'string') return `> ${block.title}`;
  return null;
}

export function toMarkdown(
  title: string,
  rows: readonly MessageRow[],
  nameOf: (agentId: string) => string,
): string {
  const parts = [`# ${title}`];
  for (const row of rows) {
    const who =
      row.author_kind === 'agent' && row.author_agent_id
        ? nameOf(row.author_agent_id)
        : row.author_kind === 'user'
          ? 'You'
          : null;
    if (!who) continue;
    const blocks = (JSON.parse(row.blocks) as MessageBlockEntity[])
      .map(blockMarkdown)
      .filter((text): text is string => text !== null && text.length > 0);
    if (blocks.length === 0) continue;
    parts.push(`## ${who} · ${toIso(row.created_at)}`, blocks.join('\n\n'));
  }
  return `${parts.join('\n\n')}\n`;
}

export function safeFileName(title: string): string {
  const base = title
    .replace(/[^\p{L}\p{N} _-]+/gu, '')
    .trim()
    .replace(/\s+/g, '-');
  return `${(base || 'conversation').slice(0, 80)}.md`;
}

export async function exportConversation(ctx: EngineCtx, id: string) {
  const conv = ctx.db.conn
    .prepare('select title from conversations where id = ? and deleted_at is null')
    .get(id) as { title: string } | undefined;
  if (!conv) throw new KodaError('conversation.not_found', { params: { id } });
  if (!ctx.exportTarget) throw new KodaError('core.internal', { detail: 'no export target' });
  const rows = ctx.db.conn
    .prepare(
      `select * from messages where session_id in (select value from json_each(?))
          and branch = 'current' and status in ('complete', 'stopped', 'failed', 'steered')
        order by ord`,
    )
    .all(JSON.stringify(transcriptSessions(ctx.db, id))) as MessageRow[];
  const content = toMarkdown(
    conv.title,
    rows,
    (agentId) => ctx.agents.get(agentId)?.name ?? agentId,
  );
  const path = await ctx.exportTarget.write(safeFileName(conv.title), content);
  return { value: { path }, changeSeq: ctx.feed.head() };
}
