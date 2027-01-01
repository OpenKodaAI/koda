import { AUTOMATION_LIMITS, type Automation } from '@koda/contracts/entities/automations';
import { AUTOMATION_RPC_LIMITS } from '@koda/contracts/rpc/automations';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import { isKodaError, KodaError, toIso } from '../../kernel';
import type { AutomationsCtx } from './context';
import { assertSchedule, ifReadable, occurrences, parseCron } from './cron';
import { automationView, detailView, preview, routineView, runView } from './view';
import { requireAutomation, type AutomationRow, type RunRow } from './rows';

/** `automations.*` and `routines.list` reads (L18 §3.1). */

type In<K extends keyof KodaInputs['automations']> = KodaInputs['automations'][K];
type Out<K extends keyof KodaOutputs['automations']> = KodaOutputs['automations'][K];

/** A page closes before this size, so it always fits one message (R4109). */
const PAGE_BYTES = 512 * 1024;
const WEEK = 7 * 24 * 3_600_000;
const TABS = {
  all: '1 = 1',
  scheduled: "trigger_kind = 'schedule'",
  event: "trigger_kind in ('event', 'webhook')",
  paused: 'enabled = 0',
} as const;

function position(cursor: string | undefined): { at: number; row: number } {
  if (cursor === undefined) return { at: Number.MAX_SAFE_INTEGER, row: Number.MAX_SAFE_INTEGER };
  const match = /^(\d{1,16}):(\d{1,16})$/.exec(cursor);
  if (!match) throw new KodaError('rpc.invalid_input', { detail: 'invalid: cursor' });
  return { at: Number(match[1]), row: Number(match[2]) };
}

export function createQueries(ctx: AutomationsCtx) {
  const { conn } = ctx.db;

  return {
    list({ tab = 'all', cursor, limit = 50 }: In<'list'>): Out<'list'> {
      const { at, row } = position(cursor);
      const rows = conn
        .prepare<[number, number, number], AutomationRow & { rowid: number }>(
          `select rowid, * from automations
            where owner_kind = 'workspace' and ${TABS[tab]} and (created_at, rowid) < (?, ?)
            order by created_at desc, rowid desc limit ?`,
        )
        .all(at, row, limit + 1);
      const items: Automation[] = [];
      let bytes = 0;
      for (const automation of rows.slice(0, limit)) {
        const view = automationView(ctx, automation, AUTOMATION_LIMITS.runsInList);
        bytes += Buffer.byteLength(JSON.stringify(view));
        if (items.length > 0 && bytes > PAGE_BYTES) break;
        items.push(view);
      }
      const last = rows[items.length - 1];
      return {
        items,
        nextCursor: last && rows.length > items.length ? `${last.created_at}:${last.rowid}` : null,
      };
    },

    get: ({ id }: In<'get'>): Out<'get'> => detailView(ctx, requireAutomation(conn, id)),

    runs({ id, cursor, limit = 50 }: In<'runs'>): Out<'runs'> {
      requireAutomation(conn, id);
      const { at, row } = position(cursor);
      const rows = conn
        .prepare<[string, number, number, number], RunRow & { rowid: number }>(
          `select rowid, * from automation_runs
            where automation_id = ? and (created_at, rowid) < (?, ?)
            order by created_at desc, rowid desc limit ?`,
        )
        .all(id, at, row, limit + 1);
      const last = rows.length > limit ? rows[limit - 1] : undefined;
      return {
        items: rows.slice(0, limit).map((run) => runView(ctx, run)),
        nextCursor: last ? `${last.created_at}:${last.rowid}` : null,
      };
    },

    overview(): Out<'overview'> {
      const active = conn
        .prepare("select count(*) from automations where owner_kind = 'workspace' and enabled = 1")
        .pluck()
        .get() as number;
      const { runs, success, failed } = conn
        .prepare(
          `select count(*) as runs, coalesce(sum(r.status = 'success'), 0) as success,
                  coalesce(sum(r.status = 'failed'), 0) as failed
             from automation_runs r join automations a on a.id = r.automation_id
            where a.owner_kind = 'workspace' and r.created_at >= ? and r.status != 'skipped'`,
        )
        .get(ctx.clock.now() - WEEK) as { runs: number; success: number; failed: number };
      const missedWhileOff = conn
        .prepare(
          `select 1 from automation_runs r join automations a on a.id = r.automation_id
            where a.owner_kind = 'workspace' and r.origin = 'local'
              and (r.cause = 'catch-up' or (r.cause = 'schedule' and r.skip_reason = 'missed'))
              and coalesce(r.missed_to, r.scheduled_at) >= ? limit 1`,
        )
        .get(ctx.clock.now() - WEEK);
      const finished = success + failed;
      return {
        active,
        runsThisWeek: runs,
        missedWhileOff: missedWhileOff !== undefined,
        ...(finished > 0 ? { successRate: success / finished } : {}),
      };
    },

    upcoming({ count = 5 }: In<'upcoming'>): Out<'upcoming'> {
      const rows = conn
        .prepare<[], Pick<AutomationRow, 'id' | 'cron' | 'tz' | 'next_run_at'>>(
          `select id, cron, tz, next_run_at from automations
            where owner_kind = 'workspace' and enabled = 1 and next_run_at is not null`,
        )
        .all();
      const next = rows.flatMap((row) =>
        ifReadable(
          () => [
            {
              id: row.id as Automation['id'],
              at: row.next_run_at ?? 0,
              later: occurrences(parseCron(row.cron ?? ''), row.tz ?? '', row.next_run_at ?? 0),
            },
          ],
          [],
        ),
      );
      const found: Out<'upcoming'> = [];
      while (found.length < Math.min(count, AUTOMATION_RPC_LIMITS.upcomingMax)) {
        const soonest = next.reduce<(typeof next)[number] | undefined>(
          (best, entry) => (best && best.at <= entry.at ? best : entry),
          undefined,
        );
        if (!soonest || soonest.at === Infinity) break;
        found.push({ automationId: soonest.id, at: toIso(soonest.at) });
        const step = soonest.later.next();
        soonest.at = step.done ? Infinity : step.value.at;
      }
      return found;
    },

    /** Text that is still being typed is not an error. */
    previewSchedule({ cron, tz, count = 5 }: In<'previewSchedule'>): Out<'previewSchedule'> {
      const now = ctx.clock.now();
      try {
        assertSchedule(cron, tz, now);
      } catch (error) {
        if (isKodaError(error)) return { valid: false, next: [] };
        throw error;
      }
      return { valid: true, next: preview(cron, tz, now, count) };
    },

    routines({ agentId }: KodaInputs['routines']['list']): KodaOutputs['routines']['list'] {
      return conn
        .prepare<[string], AutomationRow>(
          "select * from automations where owner_kind = 'agent' and agent_id = ? order by created_at, rowid",
        )
        .all(agentId)
        .map((row) => routineView(ctx, row));
    },

    automation: (id: string) => automationView(ctx, requireAutomation(conn, id)),
    routine: (id: string) => routineView(ctx, requireAutomation(conn, id)),
  };
}

export type Queries = ReturnType<typeof createQueries>;
