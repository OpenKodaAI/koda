import type { SkipReason } from '@koda/contracts/entities/automation-runs';
import {
  EventScopeSchema,
  type EventDelivery,
  type EventScope,
} from '@koda/contracts/entities/automation-trigger';
import type { WriteTx } from '../../db';
import { accept, recordSkips, type Accepted } from './accept';
import type { AutomationsCtx } from './context';
import { readAutomation, type AutomationRow } from './rows';

/**
 * The entry for events that arrive from outside (L18 §5.7.3 step 5). The caller decides which
 * automation an event starts. What a start is stays here, the same as for every other trigger.
 */

export interface EventTrigger {
  automationId: string;
  source: string;
  /** Null: the default account of the source. */
  accountId: string | null;
  event: string;
  scope: EventScope | null;
  delivery: EventDelivery;
  filter: string;
}

export interface EventPath {
  active: 'poll' | 'webhook' | 'stream';
  pollSeconds?: number;
}

export interface EventStart {
  /** `ie:<source>:<dedup key>`: one event starts an automation once. */
  ref: string;
  /** The same key on this computer and on a host. */
  key?: string;
  payloadBlob: string;
  chainDepth: number;
  /** Of the stored event. */
  seq?: number;
}

export interface EventSkip {
  reason: Extract<SkipReason, 'loop' | 'missed'>;
  ref: string;
  from: number;
  to: number;
  count: number;
  seq?: number;
}

export interface ExternalStarts {
  /** The enabled event triggers of this computer, or those an event that is stored already meets. */
  triggers(eventSeq?: number): readonly EventTrigger[];
  fire(tx: WriteTx, automationId: string, start: EventStart): Accepted;
  skip(tx: WriteTx, automationId: string, skip: EventSkip): void;
}

type Row = Pick<
  AutomationRow,
  | 'id'
  | 'event_source'
  | 'event_account_id'
  | 'event_name'
  | 'event_scope'
  | 'event_delivery'
  | 'filter'
>;

/** Undefined for a row that names no event. */
export const eventTriggerOf = (row: Row): EventTrigger | undefined =>
  row.event_source === null || row.event_name === null
    ? undefined
    : {
        automationId: row.id,
        source: row.event_source,
        accountId: row.event_account_id,
        event: row.event_name,
        scope:
          row.event_scope === null ? null : EventScopeSchema.parse(JSON.parse(row.event_scope)),
        delivery: row.event_delivery,
        filter: row.filter,
      };

export function createExternal(ctx: AutomationsCtx): ExternalStarts {
  const enabled = ctx.db.conn.prepare<[], Row>(
    `select id, event_source, event_account_id, event_name, event_scope, event_delivery, filter
       from automations where trigger_kind = 'event' and enabled = 1 order by rowid`,
  );
  const active = (tx: WriteTx, id: string, seq?: number) => {
    const row = readAutomation(tx.conn, id);
    const on = row?.enabled === 1 && row.trigger_kind === 'event';
    return on && !ctx.elsewhere?.fires(id, seq) ? row : undefined;
  };

  return {
    triggers: (seq) =>
      enabled.all().flatMap((row) => {
        const trigger = ctx.elsewhere?.fires(row.id, seq) ? undefined : eventTriggerOf(row);
        return trigger ? [trigger] : [];
      }),
    fire(tx, automationId, { ref, key, payloadBlob, chainDepth, seq }) {
      const automation = active(tx, automationId, seq);
      if (!automation) return { status: 'refused' };
      const result = accept(ctx, tx, automation, {
        cause: 'event',
        ref,
        ...(key === undefined ? {} : { key }),
        payloadBlob,
        chainDepth: Math.max(chainDepth, automation.chain_depth),
      });
      // The event owns the payload too, and may be trimmed before the run is.
      if (result.status === 'queued') ctx.payloads.share(tx, payloadBlob, result.runId);
      return result;
    },
    skip(tx, automationId, { seq, ...skip }) {
      const automation = active(tx, automationId, seq);
      if (automation) recordSkips(ctx, tx, automation, { ...skip, cause: 'event' });
    },
  };
}
