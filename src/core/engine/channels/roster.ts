import type { EngineCtx } from '../runs/context';
import { readRun } from '../runs/rows';
import {
  answeringTogether,
  busyMembers,
  channelPrompt,
  type RosterEntry,
} from '../prompts/channel';
import { requireChat } from './members';
import { homeOf } from './route';
import { workerOfRun } from './worker-rows';

/** The members that answer the same message as this run, when it is not the only one (L19 §5.1). */
function togetherOf(ctx: EngineCtx, runId: string): string | null {
  const names = ctx.db.conn
    .prepare(
      `select a.name || case when a.id = me.agent_id then ' (you)' else '' end
         from runs me join runs r on r.input_message_id = me.input_message_id
           and r.conversation_id = me.conversation_id and r.status <> 'cancelled'
         join agents a on a.id = r.agent_id
        where me.id = ? and exists (select 1 from channel_requests q where q.id = me.input_message_id)
        group by a.id order by min(r.queue_ord)`,
    )
    .pluck()
    .all(runId) as string[];
  return names.length < 2 ? null : answeringTogether(names);
}

/** What a turn in a channel is told apart from the roster, or null. */
export const turnNotesOf = (ctx: EngineCtx, runId: string): string | null =>
  [togetherOf(ctx, runId), busyOf(ctx, runId)].filter(Boolean).join('\n') || null;

/**
 * The members that worked when a run of the lead started (L19 §5.9). It is apart from the roster,
 * because the roster is in the cached part of a request and must not change with the work.
 */
function busyOf(ctx: EngineCtx, runId: string): string | null {
  const names = ctx.db.conn
    .prepare(
      `select a.name from runs me join conversations c on c.id = me.conversation_id
         join conversation_members m on m.conversation_id = c.id join agents a on a.id = m.agent_id
        where me.id = ? and c.kind = 'channel' and c.lead_agent_id = me.agent_id
          and a.id <> me.agent_id and exists (select 1 from runs r where r.agent_id = a.id
            and r.started_at < me.started_at and coalesce(r.ended_at, me.started_at + 1) > me.started_at)
        order by m.position`,
    )
    .pluck()
    .all(runId) as string[];
  return names.length === 0 ? null : busyMembers(names);
}

/** The agents a run can work with (L19 §5.9): none for a conversation with a single agent. */
export function rosterOf(ctx: EngineCtx, runId: string): string {
  const run = readRun(ctx.db, runId);
  if (!run) return '';
  const chat = requireChat(ctx.db, homeOf(ctx.db, run.conversation_id));
  const members = (
    ctx.db.conn
      .prepare(
        `select a.id, a.name, a.role, a.description, m.role = 'lead' as lead
           from conversation_members m join agents a on a.id = m.agent_id
          where m.conversation_id = ? and a.state <> 'archived'
          order by m.position, m.joined_at, m.agent_id`,
      )
      .all(chat.id) as (Omit<RosterEntry, 'lead' | 'self'> & { lead: number })[]
  ).map((m) => ({ ...m, lead: m.lead === 1, self: m.id === run.agent_id }));
  const worker = workerOfRun(ctx.db, runId);
  if (chat.kind !== 'channel') {
    return members.length > 1 ? channelPrompt({ channel: null, place: 'delegate', members }) : '';
  }
  const inside = run.conversation_id === chat.id;
  const place =
    worker?.origin === 'channel_assign'
      ? 'worker'
      : !inside
        ? 'delegate'
        : chat.lead_agent_id === run.agent_id
          ? 'lead'
          : 'member';
  return channelPrompt({ channel: `#${chat.title}`, place, members });
}
