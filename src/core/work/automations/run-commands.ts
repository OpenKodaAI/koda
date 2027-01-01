import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { accept, assertRunnable, type Accepted } from './accept';
import type { AutomationsCtx } from './context';
import type { Dispatcher } from './dispatch';
import { unconfirmed } from './enable';
import { callerRef, readPayload, type Payload } from './identity';
import { readRunRow, requireAutomation, type AutomationRow } from './rows';

/** Run now, test and cancel (L18 §3.2). */

/** Stands in for an event nobody has seen yet. */
const SAMPLE: Payload = { value: { type: 'koda.test' } };

/** Written elsewhere or by an agent, and not reviewed by a person yet (§4.1, §5.15). */
export function assertReviewed(automation: AutomationRow): void {
  if (automation.paused_reason === 'import' || unconfirmed(automation))
    throw new KodaError('automation.needs_confirmation');
}

export function createRunCommands(ctx: AutomationsCtx, dispatcher: Pick<Dispatcher, 'cancel'>) {
  const { db } = ctx;

  async function start(
    id: string,
    cause: 'manual' | 'test',
    payload: Payload | null,
    principal: Principal,
    bind?: (tx: WriteTx, runId: string) => void,
  ): Promise<string> {
    const runId = ctx.ids.next('arn');
    const write = (tx: WriteTx, payloadBlob?: string) => {
      const automation = requireAutomation(tx.conn, id);
      assertReviewed(automation);
      assertRunnable(ctx, tx.conn, automation, cause);
      const result: Accepted = accept(ctx, tx, automation, {
        cause,
        id: runId,
        ref: callerRef(runId, principal),
        ...(payloadBlob === undefined ? {} : { payloadBlob }),
      });
      if (result.status !== 'queued')
        throw new KodaError('core.internal', { detail: 'run was not queued' });
      bind?.(tx, runId);
    };
    if (payload) {
      // Before the payload is written: a refusal is common and has to be cheap.
      const automation = requireAutomation(db.conn, id);
      assertReviewed(automation);
      assertRunnable(ctx, db.conn, automation, cause);
      await ctx.payloads.put(runId, JSON.stringify(payload), write);
    } else db.write((tx) => write(tx));
    return runId;
  }

  async function lastPayload(id: string): Promise<Payload> {
    const blob = db.conn
      .prepare(
        `select payload_blob from automation_runs
          where automation_id = ? and payload_blob is not null
          order by created_at desc, rowid desc limit 1`,
      )
      .pluck()
      .get(id) as string | undefined;
    const text = blob === undefined ? null : await ctx.payloads.read(blob);
    return text === null ? SAMPLE : readPayload(text);
  }

  return {
    async runNow(id: string, value: unknown, principal: Principal): Promise<string> {
      const automation = requireAutomation(db.conn, id);
      const away = ctx.elsewhere?.fires(id) ? ctx.elsewhere : undefined;
      // The other place takes no payload of a person.
      if (value !== undefined && (away || automation.trigger_kind === 'schedule'))
        throw new KodaError('rpc.invalid_input', { detail: 'payload' });
      assertReviewed(automation);
      if (away) {
        assertRunnable(ctx, db.conn, automation, 'manual');
        return away.start(id, 'manual');
      }
      return start(id, 'manual', value === undefined ? null : { value }, principal);
    },
    /** On this computer, whoever fires it by itself. For what a desktop asks of its host. */
    async here(
      id: string,
      cause: 'manual' | 'test',
      principal: Principal,
      bind: (tx: WriteTx, runId: string) => void,
    ): Promise<string> {
      const automation = requireAutomation(db.conn, id);
      const sample = cause === 'test' && automation.trigger_kind !== 'schedule';
      return start(id, cause, sample ? await lastPayload(id) : null, principal, bind);
    },
    async test(id: string, principal: Principal): Promise<string> {
      const automation = requireAutomation(db.conn, id);
      if (ctx.elsewhere?.fires(id)) {
        assertReviewed(automation);
        assertRunnable(ctx, db.conn, automation, 'test');
        return ctx.elsewhere.start(id, 'test');
      }
      const payload = automation.trigger_kind === 'schedule' ? null : await lastPayload(id);
      return start(id, 'test', payload, principal);
    },
    lastPayload,
    cancel(runId: string, principal: Principal): void {
      db.write((tx) => {
        const run = readRunRow(tx.conn, runId);
        if (!run) throw new KodaError('rpc.not_found');
        if (!dispatcher.cancel(tx, run, principal))
          throw new KodaError('automation.run_not_active');
      });
    },
  };
}
