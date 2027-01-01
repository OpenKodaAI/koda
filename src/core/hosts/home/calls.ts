import * as z from 'zod';
import { ErrorCodeSchema } from '@koda/contracts/schemas/error';
import { publishEvent, type Db, type EventPublisher, type WriteTx } from '../../db';
import type { Clock } from '../../kernel';
import { createStanding } from './standing';

/**
 * `host_home_calls` (L24b §2.8, §5.19): the answer to every write of a host, stored with its effect.
 * A row goes when the host cannot ask again, and never while a person still has to decide about it.
 * `service` holds the name of the tool, which says the procedure too (R4981).
 */

export type HomeOutcome =
  'applied' | 'pending_approval' | 'denied' | 'failed' | 'needs_user' | 'discarded';

export interface HomeCallRow {
  hostId: string;
  callId: string;
  tool: string;
  rootRunId: string;
  runId: string;
  seq: number | null;
  outcome: HomeOutcome;
  /** What a repeat is answered with. */
  answer: unknown;
  /** What is applied when the person says so, or the approval that it waits for. */
  payload: unknown;
  at: number;
}

/** Which runs are over, or must not go on. */
export type IsOver = (run: { hostId: string; rootRunId: string; runId: string }) => boolean;

const json = z.string().transform((text) => JSON.parse(text) as unknown);
const RowSchema = z
  .object({
    host_id: z.string(),
    call_id: z.string(),
    service: z.string(),
    root_run_id: z.string(),
    run_id: z.string(),
    seq: z.int().nullable(),
    outcome: z.enum(['applied', 'pending_approval', 'denied', 'failed', 'needs_user', 'discarded']),
    result_json: json.nullable(),
    payload_json: json.nullable(),
    at: z.int(),
  })
  .transform((row): HomeCallRow => ({
    ...{ hostId: row.host_id, callId: row.call_id, tool: row.service },
    ...{ rootRunId: row.root_run_id, runId: row.run_id, seq: row.seq, outcome: row.outcome },
    ...{ answer: row.result_json, payload: row.payload_json, at: row.at },
  }));
/** Nobody has to do anything about it any more. */
const SETTLED = "('applied', 'denied', 'failed', 'discarded')";
/** A call that needs a yes and got none, because nobody was there. */
const NEEDS_YES = 'guardrail.denied';
/** Calls that are made after the answer, not with it. Their owner looks for the answer itself. */
const MADE_LATER: ReadonlySet<string> = new Set(['mcp', 'browser_fill_secret']);
/** What a call waits for. `asked`: a person applied it, and its item is open until the answer. */
const Waiting = z.looseObject({ approvalId: z.string(), asked: z.literal(true).optional() });

export function createHomeCalls(deps: {
  db: Db;
  clock: Clock;
  publisher: EventPublisher;
  /** The kill switch of this desktop is engaged, or that of the host. For who begins a call. */
  killed?(hostId: string): boolean;
}) {
  const { conn } = deps.db;
  const find = conn.prepare('select * from host_home_calls where host_id = ? and call_id = ?');
  const count = conn
    .prepare(
      "select count(*) from host_home_calls where run_id = ? and service = ? and outcome = 'applied'",
    )
    .pluck();
  const waiting = conn.prepare(
    'select * from host_home_calls where outcome = ? order by at, rowid',
  );

  function save(tx: WriteTx, row: Omit<HomeCallRow, 'at'>, code?: string): void {
    const { hostId, callId, tool, runId, outcome } = row;
    const before = RowSchema.optional().parse(find.get(hostId, callId));
    const waits = outcome === 'pending_approval' ? Waiting.safeParse(row.payload).data : undefined;
    const payload =
      waits && before?.outcome === 'needs_user' ? { ...waits, asked: true } : (row.payload ?? null);
    tx.conn
      .prepare(
        `insert into host_home_calls (host_id, call_id, service, root_run_id, run_id, replayed, seq,
             outcome, result_json, payload_json, at)
           values (@hostId, @callId, @tool, @rootRunId, @runId, @replayed, @seq, @outcome, @result,
             @payload, @at)
         on conflict (host_id, call_id) do update set outcome = excluded.outcome,
           result_json = excluded.result_json, payload_json = excluded.payload_json`,
      )
      .run({
        ...{ hostId, callId, tool, rootRunId: row.rootRunId, runId, seq: row.seq, outcome },
        replayed: row.seq === null ? 0 : 1,
        result: JSON.stringify(row.answer),
        payload: payload === null ? null : JSON.stringify(payload),
        at: before?.at ?? deps.clock.now(),
      });
    const ids = { hostId: hostId as `hst_${string}`, callId };
    const about = { entityKind: 'host', entityId: hostId };
    // A worker that only waits for a yes is announced by the one who asks for it (L19 §5.4).
    if (outcome === 'needs_user' && (code !== undefined || tool !== 'delegate'))
      publishEvent(
        deps.publisher,
        tx,
        'host.deferred_needs_user',
        'system',
        {
          ...ids,
          service: tool,
          runId: runId as `run_${string}`,
          code: ErrorCodeSchema.catch(NEEDS_YES).parse(code),
        },
        about,
      );
    // "Apply now" that asks again keeps the item until its approval is answered (§5.19).
    else if (announced(before) && outcome !== 'needs_user' && outcome !== 'pending_approval')
      publishEvent(
        deps.publisher,
        tx,
        'host.deferred_resolved',
        'system',
        { ...ids, outcome: outcome === 'applied' ? 'applied' : 'discarded' },
        about,
      );
  }

  return {
    find: (hostId: string, callId: string) => RowSchema.optional().parse(find.get(hostId, callId)),
    save,
    /** Whether the run that asked may still have its call made. */
    isServed: createStanding(deps.db, (hostId) => deps.killed?.(hostId) ?? false),
    applied: (runId: string, tool: string) => count.get(runId, tool) as number,
    /** What a person still has to decide, for the list of L25 §5.13. */
    open: () =>
      z
        .array(RowSchema)
        .parse([...waiting.all('needs_user'), ...waiting.all('pending_approval')])
        .filter(announced),
    /** Calls that wait for a person, or are under way, in their order. */
    pending: () => z.array(RowSchema).parse(waiting.all('pending_approval')),
    /** The approvals that calls wait for may have been answered, or have run out. */
    settle(tx: WriteTx, stateOf: (approvalId: string) => 'pending' | 'allowed' | 'ended'): void {
      for (const row of z.array(RowSchema).parse(waiting.all('pending_approval'))) {
        if (MADE_LATER.has(row.tool)) continue;
        const known = Waiting.safeParse(row.payload);
        const state = known.success ? stateOf(known.data.approvalId) : 'ended';
        if (state === 'pending') continue;
        save(tx, { ...row, outcome: state === 'allowed' ? 'applied' : 'denied', payload: null });
      }
    },
    /**
     * These calls were stopped, and with them the questions that nobody answered. A call that a
     * person applied is that person's own, and stays.
     */
    stopped(tx: WriteTx, ended: IsOver, cancel: (approvalId: string) => void): void {
      for (const row of z.array(RowSchema).parse(waiting.all('pending_approval'))) {
        if (MADE_LATER.has(row.tool) || !ended(row)) continue;
        const { data } = Waiting.safeParse(row.payload);
        if (!data || data.asked) continue;
        cancel(data.approvalId);
        save(tx, { ...row, outcome: 'denied', payload: null });
      }
    },
    /** The host has the answers of its backlog up to this number, so it never asks again. */
    forget(tx: WriteTx, hostId: string, through: number): void {
      tx.conn
        .prepare(
          `delete from host_home_calls where host_id = ? and seq <= ? and outcome in ${SETTLED}`,
        )
        .run(hostId, through);
    },
    /** The run is forgotten, and a run that is over asks nothing. */
    forgetRun(tx: WriteTx, runId: string): void {
      tx.conn
        .prepare(
          `delete from host_home_calls where run_id = ? and seq is null and outcome in ${SETTLED}`,
        )
        .run(runId);
    },
  };

  function announced(before: HomeCallRow | undefined): boolean {
    if (before?.outcome === 'needs_user') return true;
    return (
      before?.outcome === 'pending_approval' &&
      Waiting.safeParse(before.payload).data?.asked === true
    );
  }
}
export type HomeCalls = ReturnType<typeof createHomeCalls>;
