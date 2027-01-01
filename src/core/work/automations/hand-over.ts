import type { PausedReason } from '@koda/contracts/entities/automations';
import type { RoutineTrigger } from '@koda/contracts/entities/automation-trigger';
import type { SkipReason } from '@koda/contracts/entities/automation-runs';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { WriteTx } from '../../db';
import { prune, recordSkips } from './accept';
import type { AutomationsCtx } from './context';
import { ifReadable, nextOccurrence, occurrencesUntil } from './cron';
import { fromNow } from './enable';
import { placeOf, summaryOf } from './finish';
import { DELIVERIES_KEPT } from './hooks';
import { handoffOf, type Handoff } from './prompt';
import {
  insertRow,
  patchAutomation,
  patchRun,
  readAutomation,
  readRunRow,
  type AutomationRow,
  type RunRow,
} from './rows';
import { scan } from './schedule';
import { triggerOf } from './view';

/**
 * What an automation does when it leaves this computer, is reported on and comes back (L18 §5.13).
 * Who fires it is decided elsewhere. Every call joins the transaction that moves that record.
 */

/** A run that ended somewhere else. */
export interface ForeignRun {
  id: string;
  automationId: string;
  hostId: string;
  cause: RunRow['cause'];
  status: 'success' | 'failed' | 'skipped' | 'cancelled';
  skipReason: SkipReason | null;
  /** `s:<at>`, `w:<delivery>`, `e:<source>:<key>`: what fired it. */
  key: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number;
  activeSeconds: number;
  summary: string;
  missedCount: number | null;
  error: { code: KodaErrorCode; params?: Record<string, string | number> } | null;
  /** Of the copy that was made here before. */
  runId: string | null;
  sessionId: string | null;
}

/** A delivery of a webhook that one side took, so that the other takes it for a repeat. */
export interface KnownDelivery {
  deliveryId: string;
  outcome: 'accepted' | 'filtered';
  at: number;
}

export type Recorded = 'new' | 'known';
export interface Posted {
  conversationId: string;
  /** What the note under the message needs. */
  hostId: string;
  at: number;
}

export interface HandOver {
  read(id: string): AutomationRow | undefined;
  trigger(row: AutomationRow): RoutineTrigger;
  handoff(row: AutomationRow): Handoff | null;
  /** The schedule waits for nothing here until the automation is back. */
  leave(tx: WriteTx, id: string, hostId: string): void;
  /** The person wants it here again, although it may not be back yet. `target`: where it ran before. */
  recall(tx: WriteTx, id: string, target: string | null): void;
  /** The deliveries that are remembered, newest first. */
  deliveries(id: string): KnownDelivery[];
  reserve(tx: WriteTx, id: string, deliveries: readonly KnownDelivery[]): void;
  /** It is back: what is still owed after the newest occurrence of either side is settled at once. */
  arrive(tx: WriteTx, id: string, lastScheduledAt: number | null): void;
  /** Taken over: it starts from now, and one row stands for what nobody here saw. */
  restart(tx: WriteTx, id: string, from: number): void;
  /** What the other side counted while it fired. */
  observed(
    tx: WriteTx,
    id: string,
    facts: { lastScheduledAt: number | null; failures: number | null },
  ): void;
  pause(tx: WriteTx, id: string, reason: PausedReason, hostId: string): void;
  /** `old`: it goes to the history and nobody is told. Otherwise `settle` is owed. */
  record(tx: WriteTx, run: ForeignRun, options: { old: boolean }): Recorded;
  /** Runs of the host that are stored and not told yet, oldest first. */
  unsettled(hostId: string): string[];
  /** Posts the result where the automation wants it and tells what became of the run, once. */
  settle(tx: WriteTx, id: string): Posted | null;
}

/** The instant in a schedule's key. */
const scheduledAt = (key: string | null) => {
  const at = key?.startsWith('s:') ? Number(key.slice(2)) : NaN;
  return Number.isSafeInteger(at) ? at : null;
};

/** What the same trigger is called here (`trigger_ref`). */
function refOf(key: string | null): string | null {
  if (key?.startsWith('w:')) return key.slice(2);
  return key?.startsWith('e:') ? `i${key}` : null;
}

export function createHandOver(ctx: AutomationsCtx): HandOver {
  const { conn } = ctx.db;

  /** The run here that the same trigger started. */
  function twin(tx: WriteTx, run: ForeignRun): string | undefined {
    if (run.key === null) return undefined;
    return tx.conn
      .prepare(
        `select id from automation_runs
          where automation_id = ? and occurrence_key = ? and id != ? order by rowid limit 1`,
      )
      .pluck()
      .get(run.automationId, run.key, run.id) as string | undefined;
  }

  const copyOf = (table: 'runs' | 'sessions', id: string | null) =>
    id !== null && conn.prepare(`select 1 from ${table} where id = ?`).get(id) ? id : null;
  /** Without a copy nobody can say what it read. One that never started read nothing. */
  const taintOf = (run: Pick<ForeignRun, 'runId' | 'startedAt'>) =>
    run.startedAt !== null &&
    (run.runId === null || (ctx.engine.facts(run.runId)?.tainted ?? true));

  function tell(tx: WriteTx, automation: AutomationRow, run: RunRow): void {
    const { status, skip_reason: reason } = run;
    if (status === 'success')
      ctx.runEvent(tx, automation, run.id, { kind: 'finished', status: 'success' });
    if (status === 'failed') {
      const { code } = JSON.parse(run.error ?? '{}') as { code?: KodaErrorCode };
      ctx.runEvent(tx, automation, run.id, { kind: 'failed', code: code ?? 'core.internal' });
    }
    if (status === 'skipped' && reason !== null)
      ctx.runEvent(tx, automation, run.id, { kind: 'skipped', reason });
  }

  function post(tx: WriteTx, automation: AutomationRow, run: RunRow) {
    const { agent_id: agentId } = automation;
    if (run.status !== 'success' || run.cause === 'test') return null;
    if (run.run_id === null || agentId === null) return null;
    const final = ctx.engine.final(run.run_id);
    const conversationId = final && placeOf(ctx, tx, automation);
    if (!conversationId) return null;
    const posted = ctx.engine.deliver(tx, {
      conversationId,
      agentId,
      runId: run.run_id,
      tainted: run.tainted === 1,
      messageId: final.messageId,
    });
    return posted.status === 'posted' ? { conversationId, messageId: posted.messageId } : null;
  }

  return {
    read: (id) => readAutomation(conn, id),
    trigger: triggerOf,
    handoff: (row) => handoffOf(conn, row, ctx.engine),
    leave(tx, id, hostId) {
      patchAutomation(tx.conn, id, { next_run_at: null, runs_on_host: 1, host_id: hostId });
      ctx.touch(tx, id);
      tx.afterCommit(ctx.reschedule);
    },
    recall(tx, id, target) {
      patchAutomation(tx.conn, id, { runs_on_host: 0, host_id: target });
      ctx.touch(tx, id);
    },
    deliveries: (id) =>
      conn
        .prepare<[string, number], KnownDelivery>(
          `select delivery_id as deliveryId, outcome, received_at as at from webhook_deliveries
            where automation_id = ? and expires_at > ? order by received_at desc`,
        )
        .all(id, ctx.clock.now()),
    reserve(tx, id, deliveries) {
      const row = readAutomation(tx.conn, id);
      if (!row) return;
      const add = tx.conn.prepare(
        `insert into webhook_deliveries
           (automation_id, delivery_id, received_at, outcome, status_code, size, expires_at)
         values (?, ?, ?, ?, 202, 0, ?) on conflict do nothing`,
      );
      for (const { deliveryId, outcome, at } of deliveries)
        add.run(id, deliveryId, at, outcome, at + DELIVERIES_KEPT[row.webhook_scheme]);
    },
    arrive(tx, id, theirs) {
      const row = readAutomation(tx.conn, id);
      if (!row) return;
      const last = Math.max(row.last_scheduled_at ?? 0, theirs ?? 0);
      patchAutomation(tx.conn, id, { last_scheduled_at: last === 0 ? null : last });
      if (row.trigger_kind === 'schedule')
        ifReadable(() => {
          scan(ctx, tx, id);
        }, undefined);
      ctx.touch(tx, id);
      tx.afterCommit(ctx.reschedule);
    },
    restart(tx, id, from) {
      const row = readAutomation(tx.conn, id);
      if (!row) return;
      const now = ctx.clock.now();
      const next = ifReadable(() => fromNow(row, now), {
        last_scheduled_at: now,
        next_run_at: null,
      });
      patchAutomation(tx.conn, id, row.enabled === 1 ? next : { ...next, next_run_at: null });
      const { cron, tz } = row;
      const count =
        cron === null || tz === null
          ? 1
          : ifReadable(() => occurrencesUntil(cron, tz, { after: from, until: now }).length, 0);
      if (count > 0)
        recordSkips(ctx, tx, row, {
          reason: 'missed',
          cause: row.trigger_kind,
          ref: `takeover:${now}`,
          from,
          to: now,
          count,
        });
      ctx.touch(tx, id);
      tx.afterCommit(ctx.reschedule);
    },
    observed(tx, id, { lastScheduledAt, failures }) {
      const row = readAutomation(tx.conn, id);
      if (!row) return;
      const last = Math.max(row.last_scheduled_at ?? 0, lastScheduledAt ?? 0);
      patchAutomation(tx.conn, id, {
        ...(last === 0 ? {} : { last_scheduled_at: last }),
        ...(failures === null ? {} : { consecutive_failures: failures }),
      });
    },
    pause(tx, id, reason, hostId) {
      const row = readAutomation(tx.conn, id);
      if (row?.enabled === 1)
        ctx.pause(tx, row, reason, 'system', `host:${hostId as `hst_${string}`}`);
    },
    record(tx, run, { old }) {
      const automation = readAutomation(tx.conn, run.automationId);
      if (!automation) return 'known';
      const at = scheduledAt(run.key);
      const local =
        at === null || automation.cron === null || automation.tz === null
          ? null
          : (nextOccurrence(automation.cron, automation.tz, at - 1) ?? null);
      const columns = {
        id: run.id,
        automation_id: run.automationId,
        cause: run.cause,
        occurrence_key: run.key,
        status: run.status,
        skip_reason: run.skipReason,
        missed_count: run.missedCount,
        created_at: run.createdAt,
        started_at: run.startedAt,
        ended_at: run.endedAt,
        active_seconds: run.activeSeconds,
        summary: summaryOf(run.summary),
        error: run.error === null ? null : JSON.stringify(run.error),
        tainted: taintOf(run) ? 1 : 0,
        run_id: copyOf('runs', run.runId),
        session_id: copyOf('sessions', run.sessionId),
        origin: 'host',
        host_id: run.hostId,
        delivered_at: old ? ctx.clock.now() : null,
      };
      const other = twin(tx, run);
      const added =
        other === undefined
          ? insertRow(tx.conn, 'automation_runs', {
              ...columns,
              scheduled_at: at,
              local_occurrence: local?.at === at ? local.local : null,
              trigger_ref: refOf(run.key),
            })
          : insertRow(tx.conn, 'automation_runs', {
              ...columns,
              trigger_ref: `host-dup:${run.id}`,
              dup_of_run_id: other,
            });
      if (added === 0) return 'known';
      prune(ctx, tx, automation);
      ctx.touchRuns(tx, automation.id);
      return 'new';
    },
    unsettled: (hostId) =>
      conn
        .prepare(
          `select id from automation_runs
            where origin = 'host' and host_id = ? and delivered_at is null order by created_at, rowid`,
        )
        .pluck()
        .all(hostId) as string[],
    settle(tx, id) {
      const run = readRunRow(tx.conn, id);
      const automation = run && readAutomation(tx.conn, run.automation_id);
      if (!run || !automation || run.delivered_at !== null) return null;
      const posted = post(tx, automation, run);
      patchRun(tx.conn, id, {
        delivered_at: ctx.clock.now(),
        output_message_id: posted?.messageId ?? null,
      });
      tell(tx, automation, run);
      ctx.touchRuns(tx, automation.id);
      return posted && run.host_id !== null
        ? {
            conversationId: posted.conversationId,
            hostId: run.host_id,
            at: run.started_at ?? run.created_at,
          }
        : null;
    },
  };
}
