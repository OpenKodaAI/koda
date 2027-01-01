import type { RoutineTrigger } from '@koda/contracts/entities/automation-trigger';
import type { PausedReason } from '@koda/contracts/entities/automations';
import type { WriteTx } from '../../db';
import type { AutomationsCtx } from './context';
import type { Definitions } from './definitions';
import { precheckColumns, triggerColumns } from './draft';
import { fromNow } from './enable';
import {
  forgetLocalTimes,
  insertRow,
  patchAutomation,
  readAutomation,
  type AutomationRow,
} from './rows';

/**
 * An automation that a desktop installed on this host (L18 §5.13.2, L24b §5.33.4). The row has the
 * id it has there and is changed by the desktop alone. Nothing is delivered here: the results go
 * back with the runs, and the desktop puts them where the person wants them.
 */

export interface InstalledAutomation {
  id: string;
  agentId: string;
  name: string;
  prompt: string;
  trigger: RoutineTrigger;
  maxRunSeconds: number;
  maxRunsPerHour: number;
  skipIfUnchanged: boolean;
  precheck: { argv: string[]; cwd?: string | undefined } | null;
  author: AutomationRow['author_kind'];
  originModeCap: AutomationRow['origin_mode_cap'];
  chainDepth: number;
  /** Runs before this moment leave nothing for the next one. */
  handoffAfter: number | null;
  webhookSecretRef: string | null;
}

/** What the host tells of it (`InstallObservedV1`). */
export interface InstalledFacts {
  pausedReason: PausedReason | null;
  enabled: boolean;
  lastScheduledAt: number | null;
  nextRunAt: number | null;
  failures: number;
  webhookToken: string | null;
}

export interface InstalledAutomations {
  /** A new one is off until it is turned on. */
  place(tx: WriteTx, automation: InstalledAutomation): void;
  /**
   * It counts from now. `since` is for one that this host never had: the last occurrence that the
   * desktop took, so what came after it is owed here. One that is on already goes on.
   */
  turnOn(tx: WriteTx, id: string, since?: number | null): void;
  turnOff(tx: WriteTx, id: string, reason: PausedReason): void;
  facts(id: string): InstalledFacts | undefined;
  row(id: string): AutomationRow | undefined;
  /** With its runs, once the desktop has them. */
  drop(tx: WriteTx, id: string): void;
}

export function createInstalled(
  ctx: AutomationsCtx,
  definitions: Pick<Definitions, 'remove'>,
): InstalledAutomations {
  const { conn } = ctx.db;

  function columns(automation: InstalledAutomation, before: AutomationRow | undefined) {
    const { trigger } = automation;
    const webhook = trigger.kind === 'webhook';
    return {
      ...triggerColumns(ctx, asDraft(trigger), before),
      ...precheckColumns(automation.precheck),
      created_at: before?.created_at ?? ctx.clock.now(),
      ...{ agent_id: automation.agentId, name: automation.name, prompt: automation.prompt },
      ...{ max_run_seconds: automation.maxRunSeconds, chain_depth: automation.chainDepth },
      ...{ max_runs_per_hour: automation.maxRunsPerHour, author_kind: automation.author },
      ...{ origin_mode_cap: automation.originModeCap, handoff_after: automation.handoffAfter },
      skip_if_unchanged: Number(automation.skipIfUnchanged && automation.precheck !== null),
      // The model comes with the template of its runs, and the desktop delivers the result.
      ...{ model_id: null, destination_kind: 'none' as const, destination_label: '' },
      webhook_token: webhook ? (before?.webhook_token ?? ctx.token()) : null,
      webhook_secret_ref: webhook ? automation.webhookSecretRef : null,
      updated_at: ctx.clock.now(),
    };
  }

  return {
    row: (id) => readAutomation(conn, id),
    place(tx, automation) {
      const { id } = automation;
      const before = readAutomation(tx.conn, id);
      const next = columns(automation, before);
      if (!before) {
        insertRow(tx.conn, 'automations', {
          ...next,
          ...{ id, owner_kind: id.startsWith('rtn_') ? 'agent' : 'workspace' },
          enabled: 0,
        });
      } else {
        patchAutomation(tx.conn, id, next);
        const moved = (['trigger_kind', 'cron', 'tz'] as const).some(
          (column) => next[column] !== before[column],
        );
        if (moved) {
          forgetLocalTimes(tx.conn, id);
          const { last_scheduled_at, next_run_at } = fromNow(
            { ...before, ...next },
            ctx.clock.now(),
          );
          patchAutomation(tx.conn, id, {
            last_scheduled_at,
            next_run_at: before.enabled === 1 ? next_run_at : null,
          });
        }
      }
      ctx.touch(tx, id);
      tx.afterCommit(ctx.reschedule);
    },
    turnOn(tx, id, since) {
      const row = readAutomation(tx.conn, id);
      if (!row || row.enabled === 1) return;
      const now = ctx.clock.now();
      patchAutomation(tx.conn, id, {
        ...{ enabled: 1, paused_reason: null, paused_on: null, consecutive_failures: 0 },
        ...(since === undefined || since === null
          ? fromNow(row, now)
          : // The next look at the schedule decides what is run and what was missed.
            {
              last_scheduled_at: since,
              next_run_at: row.trigger_kind === 'schedule' ? now : null,
            }),
      });
      ctx.touch(tx, id);
      tx.afterCommit(ctx.reschedule);
    },
    turnOff: (tx, id, reason) => {
      const row = readAutomation(tx.conn, id);
      if (row) ctx.pause(tx, row, reason);
    },
    facts(id) {
      const row = readAutomation(conn, id);
      return (
        row && {
          ...{ enabled: row.enabled === 1, pausedReason: row.paused_reason },
          ...{ lastScheduledAt: row.last_scheduled_at, nextRunAt: row.next_run_at },
          ...{ failures: row.consecutive_failures, webhookToken: row.webhook_token },
        }
      );
    },
    drop: (tx, id) => {
      if (readAutomation(tx.conn, id)) definitions.remove(tx, id, 'system');
    },
  };
}

/** A stored trigger as the one of a draft, which names its app `source`. */
function asDraft(trigger: RoutineTrigger): Parameters<typeof triggerColumns>[1] {
  if (trigger.kind !== 'event') return trigger as Parameters<typeof triggerColumns>[1];
  const { integrationId, ...rest } = trigger;
  return { ...rest, source: integrationId } as Parameters<typeof triggerColumns>[1];
}
