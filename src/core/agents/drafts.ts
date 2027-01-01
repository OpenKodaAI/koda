import type * as z from 'zod';
import { AgentDraftSchema, DraftIdSchema, type AgentDraft } from '@koda/contracts/entities/agent';
import type { SaveDraftInputSchema } from '@koda/contracts/rpc/agents';
import type { AgentsContext } from './context';
import type { CallContext } from './ports';

/** Creation drafts (L10 §2 `agent_drafts`, §4.2): one open draft per client, 7 days idle. */

const EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The `client_id` of a draft: the principal. A desktop window gets a new client id on every
 * reload, so keying by it would lose the draft the Create page resumes; a device keeps its own.
 */
export function draftOwner(call: CallContext): string {
  return call.principal;
}

function purge(ctx: AgentsContext): void {
  const cutoff = ctx.clock.now() - EXPIRY_MS;
  const stale = ctx.db.conn
    .prepare('select count(*) from agent_drafts where updated_at < ?')
    .pluck()
    .get(cutoff) as number;
  if (stale > 0) {
    ctx.db.write(() => {
      ctx.db.conn.prepare('delete from agent_drafts where updated_at < ?').run(cutoff);
    });
  }
}

export function getDraft(ctx: AgentsContext, call: CallContext): AgentDraft | null {
  purge(ctx);
  const row = ctx.db.conn
    .prepare('select id, step, form from agent_drafts where client_id = ?')
    .get(draftOwner(call)) as { id: string; step: string; form: string } | undefined;
  if (!row) return null;
  const parsed = AgentDraftSchema.safeParse({
    id: row.id,
    step: row.step,
    form: JSON.parse(row.form) as unknown,
  });
  // A draft written by an older form shape is not resumable: start over.
  return parsed.success ? parsed.data : null;
}

/** Upserts this client's draft and returns its id. Drafts publish no topic (no feed row). */
export function saveDraft(
  ctx: AgentsContext,
  input: z.output<typeof SaveDraftInputSchema>,
  call: CallContext,
) {
  purge(ctx);
  const owner = draftOwner(call);
  const id = ctx.db.write(() => {
    const existing = ctx.db.conn
      .prepare('select id from agent_drafts where client_id = ?')
      .pluck()
      .get(owner) as string | undefined;
    const draftId = existing ?? ctx.ids.next('drf');
    ctx.db.conn
      .prepare(
        `insert into agent_drafts (id, client_id, step, form, updated_at) values (?, ?, ?, ?, ?)
         on conflict (client_id) do update set step = excluded.step, form = excluded.form,
         updated_at = excluded.updated_at`,
      )
      .run(draftId, owner, input.step, JSON.stringify(input.form), ctx.clock.now());
    return draftId;
  });
  return { value: { id: DraftIdSchema.parse(id) }, changeSeq: ctx.feed.head() };
}

/** Removes this client's draft `id`; an unknown id is a no-op. */
export function discardDraft(ctx: AgentsContext, id: string, call: CallContext) {
  ctx.db.write(() => {
    ctx.db.conn
      .prepare('delete from agent_drafts where id = ? and client_id = ?')
      .run(id, draftOwner(call));
  });
  return { value: { ok: true as const }, changeSeq: ctx.feed.head() };
}
