import type * as z from 'zod';
import { KeyTextSchema } from '@koda/contracts/text';
import type { AgentActivity } from '@koda/contracts/entities/agent';
import type { ActivityInputSchema, ListInputSchema } from '@koda/contracts/rpc/agents';
import { KodaError, toIso } from '../kernel';
import { requireAgent, type AgentsContext } from './context';
import { summariesOf } from './view';

/** Read procedures: `agents.list`, `agents.activity`, `agents.instructionVersions` (L10 §3.1). */

/** Cursor `<number>:<id>` of a keyset page. */
export function readCursor(cursor: string | undefined): { n: number; id: string } | null {
  if (cursor === undefined) return null;
  const cut = cursor.indexOf(':');
  const n = Number(cursor.slice(0, cut));
  if (cut < 1 || !Number.isSafeInteger(n)) {
    throw new KodaError('rpc.invalid_input', { detail: 'invalid: cursor' });
  }
  return { n, id: cursor.slice(cut + 1) };
}

export function list(ctx: AgentsContext, input: z.output<typeof ListInputSchema>) {
  const after = readCursor(input.cursor) ?? { n: Number.MIN_SAFE_INTEGER, id: '' };
  const states = input.state === 'active' ? ['active', 'paused'] : ['archived'];
  const rows = ctx.store.page(states, { sortKey: after.n, id: after.id }, input.limit + 1);
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return {
    items: summariesOf(page, ctx.views),
    nextCursor: rows.length > input.limit && last ? `${last.sort_key}:${last.id}` : null,
  };
}

interface ActivityRow {
  id: string;
  at: number;
  kind: AgentActivity['kind'];
  key: string;
  params: string;
  ref_type: string | null;
  ref_id: string | null;
}

function activityOf(row: ActivityRow): AgentActivity {
  return {
    id: row.id,
    at: toIso(row.at),
    kind: row.kind,
    summary: KeyTextSchema.parse({ key: row.key, params: JSON.parse(row.params) as unknown }),
    ref: row.ref_type && row.ref_id ? { type: row.ref_type, id: row.ref_id } : null,
  };
}

/** Newest first; `limit` rows after `cursor`. */
export function activityPage(
  ctx: Pick<AgentsContext, 'db'>,
  agentId: string,
  limit: number,
  cursor?: string,
): { items: AgentActivity[]; nextCursor: string | null } {
  const after = readCursor(cursor) ?? { n: Number.MAX_SAFE_INTEGER, id: '￿' };
  const rows = ctx.db.conn
    .prepare(
      `select a.id, a.at, a.kind, a.key, a.ref_type, a.ref_id,
        case when a.kind='memory' then json_object('title',m.title) else a.params end params
       from agent_activity a left join memories m
         on a.ref_type='memory' and a.ref_id=m.id and a.agent_id=m.agent_id and m.status='active'
       where a.agent_id = ? and (a.at < ? or (a.at = ? and a.id < ?))
       and (a.kind <> 'memory' or m.id is not null)
       order by a.at desc, a.id desc limit ?`,
    )
    .all(agentId, after.n, after.n, after.id, limit + 1) as ActivityRow[];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(activityOf),
    nextCursor: rows.length > limit && last ? `${last.at}:${last.id}` : null,
  };
}

export function activity(ctx: AgentsContext, input: z.output<typeof ActivityInputSchema>) {
  requireAgent(ctx, input.id);
  return activityPage(ctx, input.id, input.limit, input.cursor);
}

export function instructionVersions(ctx: AgentsContext, id: string) {
  requireAgent(ctx, id);
  return ctx.store.versions(id).map((v) => ({
    version: v.version,
    author: v.author,
    createdAt: toIso(v.created_at),
    text: v.text,
  }));
}
