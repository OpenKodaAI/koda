import type { WriteTx } from '../../db';
import type { EventIntakeDeps, EventResource } from './ports';
import type { Conn, VendorWriteRow } from './rows';

/** What runs wrote to a vendor, so its echo starts no loop (L18 §5.12, §5.7.3 steps 2 and 5). */

const MINUTE = 60_000;
/** Vendor clocks may be behind this computer's. */
const CLOCK_ALLOWANCE = MINUTE;
const AFTER_RUN = 2 * MINUTE;

type Account = Pick<EventResource, 'source' | 'accountId'>;

export interface Cause {
  runId: string;
  automationId: string | null;
  /** Of the event: one more than the run's. */
  chainDepth: number;
}

/** One integration tool call of a run that can create an item. */
export interface VendorCall extends Account {
  stepId: string;
  runId: string;
  timeoutMs: number;
}

export function createVendorWrites(
  deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'runs' | 'accounts'>,
) {
  const { db, clock } = deps;
  interface Open extends VendorCall {
    startedAt: number;
    /** Undefined until the vendor answered. */
    vendorItemId?: string | null;
    cancel(): void;
  }
  const open = new Map<string, Open>();
  const listeners = new Set<() => void>();
  const byId = db.conn.prepare<[string, string, string], VendorWriteRow>(
    `select * from vendor_writes where source = ? and account_id = ? and vendor_id = ?`,
  );
  const byActor = db.conn.prepare<[string, string, string, number], VendorWriteRow>(
    `select * from vendor_writes
      where source = ? and account_id = ? and actor_id = ? and at <= ? order by at desc`,
  );

  function settle(stepId: string): void {
    const call = open.get(stepId);
    if (!call) return;
    call.cancel();
    open.delete(stepId);
    for (const listener of listeners) listener();
  }

  function insert(conn: Conn, call: Open, vendorId: string, actorId: string | null): void {
    const run = deps.runs.get(call.runId);
    conn
      .prepare(
        `insert into vendor_writes
           (source, account_id, vendor_id, run_id, automation_id, chain_depth, at, actor_id)
         values (?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing`,
      )
      .run(
        call.source,
        call.accountId,
        vendorId,
        call.runId,
        run?.automationId ?? null,
        run?.chainDepth ?? 0,
        actorId === null ? clock.now() : call.startedAt - CLOCK_ALLOWANCE,
        actorId,
      );
  }

  /**
   * An item the vendor never named is known by who wrote it and when. The row is there from before
   * the request, so a call that a crash cut off leaves its trace too.
   */
  const unnamed = (stepId: string) => `actor:${stepId}`;
  const drop = ({ source, accountId, stepId }: Open, conn: Conn) =>
    conn
      .prepare('delete from vendor_writes where source = ? and account_id = ? and vendor_id = ?')
      .run(source, accountId, unnamed(stepId));

  const causeOf = (row: VendorWriteRow): Cause => ({
    runId: row.run_id,
    automationId: row.automation_id,
    chainDepth: row.chain_depth + 1,
  });

  return {
    /** Before the request leaves: its echo can arrive before its answer does. */
    started(input: VendorCall): void {
      settle(input.stepId);
      const call: Open = {
        ...input,
        startedAt: clock.now(),
        cancel: clock.setTimer(input.timeoutMs, () => settle(input.stepId)),
      };
      open.set(input.stepId, call);
      const actorId = deps.accounts.actorOf(input.accountId);
      if (actorId !== null) db.write((tx) => insert(tx.conn, call, unnamed(input.stepId), actorId));
    },
    /** The vendor made something. Null when its answer does not say what. */
    created(stepId: string, vendorItemId: string | null): void {
      const call = open.get(stepId);
      if (call) call.vendorItemId = vendorItemId;
    },
    /** Whether the call made something that its result has to be stored with. */
    wrote: (stepId: string): boolean => open.get(stepId)?.vendorItemId !== undefined,
    /** In the transaction that keeps the tool result. */
    record(tx: WriteTx, stepId: string): void {
      const call = open.get(stepId);
      if (!call) return;
      if (typeof call.vendorItemId === 'string') {
        insert(tx.conn, call, call.vendorItemId, null);
        drop(call, tx.conn);
      }
      tx.afterCommit(() => settle(stepId));
    },
    /**
     * The answer was an error, or none came. The vendor may have done it all the same (`unknown`),
     * and then the trace stays as for an answer without an id.
     */
    failed(stepId: string, unknown: boolean): void {
      const call = open.get(stepId);
      if (call && !unknown) db.write((tx) => drop(call, tx.conn));
      settle(stepId);
    },
    /** Whether a run of an automation is writing there right now. */
    pending({ source, accountId }: Account): boolean {
      return [...open.values()].some(
        (call) =>
          call.source === source &&
          call.accountId === accountId &&
          typeof deps.runs.get(call.runId)?.automationId === 'string',
      );
    },
    onSettled(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    causeOf(
      { source, accountId }: Account,
      item: { id: string; actorId: string | null; occurredAt: number; runId?: string },
    ): Cause | null {
      const named = byId.get(source, accountId, item.id);
      if (named) return causeOf(named);
      const run = item.runId === undefined ? undefined : deps.runs.get(item.runId);
      if (item.runId !== undefined && run)
        return {
          runId: item.runId,
          automationId: run.automationId,
          chainDepth: run.chainDepth + 1,
        };
      if (item.actorId === null) return null;
      const inFlight = new Set([...open.keys()].map(unnamed));
      for (const row of byActor.all(source, accountId, item.actorId, item.occurredAt)) {
        // Its answer will say more, and the match waits for it.
        if (inFlight.has(row.vendor_id)) continue;
        const endedAt = deps.runs.get(row.run_id)?.endedAt;
        if (endedAt === null || (endedAt !== undefined && item.occurredAt <= endedAt + AFTER_RUN))
          return causeOf(row);
      }
      return null;
    },
    stop(): void {
      for (const call of open.values()) call.cancel();
      open.clear();
      listeners.clear();
    },
  };
}

export type VendorWrites = ReturnType<typeof createVendorWrites>;
