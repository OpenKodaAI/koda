import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import type { HomeCall, Provenance, Reply } from './ports';

/** `deferred_home_calls` (L24b §2.7): the writes that wait for the desktop, in their order. */

/** Never fewer, never dropped: the next one makes its run wait (core4#16). */
export const MOST_PENDING = 500;

const json = z.string().transform((text) => JSON.parse(text) as unknown);
const params = z.record(z.string(), z.union([z.string(), z.number()])).optional();
export const ReplySchema: z.ZodType<Reply> = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('done'),
    output: z.unknown(),
    untrusted: z.boolean(),
    isError: z.literal(true).exactOptional(),
  }),
  z.object({ status: z.literal('pending_approval'), output: z.unknown() }),
  z.object({ status: z.literal('failed'), code: z.string().max(200), params }),
  z.object({
    status: z.literal('worker'),
    workerRunId: z.string().max(64),
    where: z.enum(['host', 'desktop']),
  }),
]);
const Row = z.object({
  call_id: z.string(),
  seq: z.int(),
  root_run_id: z.string(),
  run_id: z.string(),
  service: z.string(),
  input_json: json,
  recorded_at: z.int(),
  taint_state: z.enum(['clean', 'exposed', 'tainted']),
  taint_sources_json: json.pipe(
    z.array(z.object({ kind: z.string(), ref: z.string().exactOptional() })),
  ),
  instruction_source: z.enum(['owner', 'agent', 'external']),
  unattended: z.int().transform((value) => value === 1),
  chain_depth: z.int(),
  mode: z.string(),
  result_json: json.pipe(ReplySchema).nullable(),
  state: z.enum(['pending', 'stored']),
});
export type Deferred = z.infer<typeof Row>;

export function createDeferred(db: Db) {
  const { conn } = db;
  const one = conn.prepare('select * from deferred_home_calls where call_id = ?');
  const next = conn.prepare(
    "select * from deferred_home_calls where state = 'pending' and seq > ? order by seq limit ?",
  );
  const count = conn
    .prepare("select count(*) from deferred_home_calls where state = 'pending'")
    .pluck();
  const covered = conn
    .prepare(
      `select coalesce((select min(seq) - 1 from deferred_home_calls where state = 'pending'),
         (select max(seq) from deferred_home_calls), 0)`,
    )
    .pluck();
  const insert = conn.prepare(
    `insert into deferred_home_calls (call_id, seq, root_run_id, run_id, service, input_json,
       recorded_at, taint_state, taint_sources_json, instruction_source, unattended, chain_depth,
       mode)
     select @callId, coalesce((select max(seq) from deferred_home_calls), 0) + 1, @rootRunId,
       @runId, @tool, @input, @at, @taint, @sources, @instructionSource, @unattended, @chainDepth,
       @mode`,
  );
  const forget = conn.prepare(
    // The last one stays, so that a number is never used twice. A call that its run has not read
    // yet stays as well.
    `delete from deferred_home_calls where state = 'stored' and seq <= ?
       and seq < (select max(seq) from deferred_home_calls)
       and not exists (select 1 from tool_calls t
         where t.step_id = call_id and t.status = 'running')`,
  );

  return {
    find: (callId: string): Deferred | undefined => Row.optional().parse(one.get(callId)),
    pending: () => count.get() as number,
    /** The highest number with nothing pending at or below it. */
    storedThrough: () => covered.get() as number,
    after: (seq: number, limit: number): Deferred[] => z.array(Row).parse(next.all(seq, limit)),
    /** With the tool as its service: the desktop's procedure follows from it. */
    add(
      _tx: WriteTx,
      { runId, callId, tool, input }: Pick<HomeCall, 'runId' | 'callId' | 'tool' | 'input'>,
      { sessionId: _session, sources, unattended, ...by }: Provenance,
      at: number,
    ): void {
      insert.run({
        ...{ ...by, runId, callId, tool, at, unattended: unattended ? 1 : 0 },
        ...{ input: JSON.stringify(input ?? null), sources: JSON.stringify(sources) },
      });
    },
    answer(tx: WriteTx, callId: string, result: Reply): void {
      tx.conn
        .prepare(
          `update deferred_home_calls set state = 'stored', result_json = ?
            where call_id = ? and state = 'pending'`,
        )
        .run(JSON.stringify(result), callId);
    },
    forget: (_tx: WriteTx, ackedSeq: number) => void forget.run(ackedSeq),
  };
}
export type DeferredCalls = ReturnType<typeof createDeferred>;
