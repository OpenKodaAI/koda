import * as z from 'zod';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { WriteTx } from '../db';
import type { AgentsContext } from './context';
import { invalid, routineSchema, type Routine } from './package-format';

export const REVIEW_TTL = 3_600_000;
const retained = z.object({ agentId: idSchema('agt'), routines: z.array(routineSchema).max(20) });
type Conn = Pick<WriteTx['conn'], 'prepare'>;

/** L18 adopts the portable definition (R4120), never a trigger binding or a running state. */
export function pausedManifest(agentId: string, routines: readonly Routine[]) {
  const parsed = retained.safeParse({ agentId, routines });
  if (!parsed.success) invalid();
  return JSON.stringify({
    agentId,
    routines: parsed.data.routines.map((r) => ({ ...r, enabled: false, pausedReason: 'import' })),
  });
}

export function importedRoutines(conn: Conn, agentId: string) {
  const rows = conn
    .prepare(
      `select manifest from agent_imports where state='committed' and json_extract(manifest,'$.agentId')=?`,
    )
    .pluck()
    .all(agentId);
  return rows.flatMap((raw) => {
    const result = retained.safeParse(JSON.parse(String(raw)));
    if (!result.success) invalid();
    return result.data.routines;
  });
}

interface Row {
  name: string;
  prompt: string;
  trigger_kind: 'schedule' | 'event' | 'webhook';
  cron: string;
  tz: string;
  missed_policy: string;
  catch_up_max: number;
  overlap: string;
  event_source: string;
  event_name: string;
  event_delivery: string;
  filter: string;
  webhook_scheme: string;
}

/** The routines of an agent for its package: no account, resource, address or secret (§5.9). */
export function portableRoutines(conn: Conn, agentId: string): Routine[] {
  const rows = conn
    .prepare(
      `select name, prompt, trigger_kind, cron, tz, missed_policy, catch_up_max, overlap,
         event_source, event_name, event_delivery, filter, webhook_scheme
       from automations where owner_kind='agent' and agent_id=? order by created_at, id`,
    )
    .all(agentId) as Row[];
  return rows.map((r) => {
    const { trigger_kind: kind, overlap, filter } = r;
    const trigger = {
      schedule: { cron: r.cron, tz: r.tz, missed: r.missed_policy, catchUpMax: r.catch_up_max },
      event: { source: r.event_source, event: r.event_name, delivery: r.event_delivery, filter },
      webhook: { scheme: r.webhook_scheme, filter },
    }[kind];
    return routineSchema.parse({
      name: r.name,
      instruction: r.prompt,
      trigger: { kind, overlap, ...trigger },
    });
  });
}

export function copyRoutines(ctx: AgentsContext, tx: WriteTx, from: string, to: string) {
  const routines = importedRoutines(tx.conn, from);
  if (!routines.length) return;
  const now = ctx.clock.now();
  tx.conn
    .prepare(
      `insert into agent_imports(id,client_id,staging_dir,manifest,review,state,created_at,expires_at)
    values(?,'','',?,'{}','committed',?,?)`,
    )
    .run(ctx.ids.next('imp'), pausedManifest(to, routines), now, now + REVIEW_TTL);
}

export function removeRoutines(tx: WriteTx, agentId: string) {
  tx.conn
    .prepare(
      `delete from agent_imports where state='committed' and json_extract(manifest,'$.agentId')=?`,
    )
    .run(agentId);
}

/** Detached databases only. Keep portable, disabled definitions for existing agents. */
export function clearAgentReviews(conn: WriteTx['conn']) {
  conn
    .prepare(
      `delete from agent_imports where state!='committed'
   or not exists(select 1 from agents a where a.id=json_extract(manifest,'$.agentId'))`,
    )
    .run();
  const keep = conn.prepare(
    `update agent_imports set client_id='',job_id=null,staging_dir='',review='{}',manifest=? where id=?`,
  );
  const drop = conn.prepare('delete from agent_imports where id=?');
  for (const row of conn.prepare('select id,manifest from agent_imports').all() as {
    id: string;
    manifest: string;
  }[]) {
    const parsed = retained.safeParse(JSON.parse(row.manifest));
    if (parsed.success && parsed.data.routines.length)
      keep.run(pausedManifest(parsed.data.agentId, parsed.data.routines), row.id);
    else drop.run(row.id);
  }
}
