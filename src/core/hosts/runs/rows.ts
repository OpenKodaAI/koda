import * as z from 'zod';
import { LinkInputSchema } from '@koda/contracts/link/run-bundle';
import type { Db, WriteTx } from '../../db';

/** Rows of `host_runs`: each run of a host that this desktop knows (L24b §2.4, §4.6). */

const STATES = ['outbox', 'dispatching', 'accepted', 'tombstoned', 'rejected', 'ended'] as const;
export type HostRunState = (typeof STATES)[number];
/** The run may still do something there, or will. */
export const OPEN: ReadonlySet<HostRunState> = new Set(['outbox', 'dispatching', 'accepted']);
/** They take one of the places of the host (L24b §5.11). */
export const AT_WORK = ['dispatching', 'accepted'] as const;

const RowSchema = z.object({
  run_id: z.string(),
  host_id: z.string(),
  session_id: z.string(),
  kind: z.enum(['root', 'worker', 'autonomous', 'sub']),
  root_run_id: z.string(),
  grants_run_id: z.string(),
  state: z.enum(STATES),
  input_json: z
    .string()
    .nullable()
    .transform((text) => (text === null ? null : LinkInputSchema.parse(JSON.parse(text)))),
  bundle_sha256: z.string().nullable(),
  credentials_sent: z.literal([0, 1]).transform(Boolean),
  pending_control: z.literal('stop').nullable(),
  period_cap_micro_usd: z.int().nullable(),
  start_sent_at: z.int().nullable(),
  created_at: z.int(),
  /** Of the run itself. */
  status: z.string(),
  hold_reason: z.string().nullable(),
  error_code: z.string().nullable(),
});
export type HostRunRow = z.infer<typeof RowSchema>;

export interface HostRunPatch {
  state?: HostRunState;
  input_json?: null;
  bundle_sha256?: string;
  model_ids?: string;
  home_grants?: string;
  run_cap_micro_usd?: number | null;
  period_cap_micro_usd?: number | null;
  cap_basis?: 'billed' | 'equivalent';
  credentials_expire_at?: number | null;
  credentials_sent?: 0 | 1;
  pending_control?: 'stop' | null;
  start_sent_at?: number;
  dispatched_at?: number;
  ended_at?: number;
}

/** What a run is when its row is made. The rest comes with its bundle, or never. */
export interface NewHostRun {
  run_id: string;
  host_id: string;
  session_id: string;
  kind: HostRunRow['kind'];
  root_run_id: string;
  grants_run_id: string;
  state: HostRunState;
  input_json: string | null;
  dispatched_at: number | null;
  ended_at: number | null;
  created_at: number;
  /** The call that asked for this worker. */
  caller_call_id?: string | null;
  /** Of a run that the host began with an installed template: what is in that (§5.17, §5.19). */
  given?: Pick<HostRunPatch, 'model_ids' | 'home_grants' | 'run_cap_micro_usd' | 'cap_basis'>;
}

type Reader = Pick<Db, 'conn'>;

const SELECT = `select h.run_id, h.host_id, h.session_id, h.kind, h.root_run_id, h.grants_run_id,
    h.state, h.input_json, h.bundle_sha256, h.credentials_sent, h.pending_control,
    h.period_cap_micro_usd, h.start_sent_at, h.created_at, r.status, r.hold_reason, r.error_code
  from host_runs h join runs r on r.id = h.run_id`;
const ORDER = 'order by h.created_at, h.rowid';

const parse = (rows: unknown[]): HostRunRow[] => rows.map((row) => RowSchema.parse(row));

export const hostRun = (db: Reader, runId: string): HostRunRow | undefined =>
  parse(db.conn.prepare(`${SELECT} where h.run_id = ?`).all(runId))[0];

export const runsOfSession = (db: Reader, sessionId: string): HostRunRow[] =>
  parse(db.conn.prepare(`${SELECT} where h.session_id = ? ${ORDER}`).all(sessionId));

export const runsOfHost = (
  db: Reader,
  hostId: string,
  states: readonly HostRunState[],
): HostRunRow[] =>
  parse(
    db.conn
      .prepare(
        `${SELECT} where h.host_id = ? and h.state in (select value from json_each(?)) ${ORDER}`,
      )
      .all(hostId, JSON.stringify(states)),
  );

export function addHostRun(tx: WriteTx, { given, ...row }: NewHostRun): void {
  tx.conn
    .prepare(
      `insert into host_runs (run_id, host_id, session_id, kind, root_run_id, grants_run_id, state,
         input_json, caller_call_id, run_cap_micro_usd, cap_basis, dispatched_at, ended_at,
         created_at)
       values (@run_id, @host_id, @session_id, @kind, @root_run_id, @grants_run_id, @state,
         @input_json, @caller_call_id, 0, 'billed', @dispatched_at, @ended_at, @created_at)`,
    )
    .run({ caller_call_id: null, ...row });
  if (given) patchHostRun(tx, row.run_id, given);
}

export function patchHostRun(tx: WriteTx, runId: string, patch: HostRunPatch): void {
  const names = Object.keys(patch);
  tx.conn
    .prepare(
      `update host_runs set ${names.map((name) => `${name} = @${name}`).join(', ')}
        where run_id = @runId`,
    )
    .run({ ...patch, runId });
}

/** The session of the host that a mirror copies, and how far. */
export interface MirrorRow {
  id: string;
  conversation_id: string;
  host_id: string;
  mirror_of: string | null;
  sync_state: 'behind' | 'live' | 'detached';
  last_seq: number;
}
const MIRROR = `select id, conversation_id, host_id, mirror_of, sync_state, last_seq from sessions
  where sync_state is not null`;

export const mirrorRow = (db: Reader, sessionId: string) =>
  db.conn.prepare(`${MIRROR} and id = ?`).get(sessionId) as MirrorRow | undefined;

/** Every mirror of a host that still follows it. */
export const mirrorsOf = (db: Reader, hostId: string) =>
  db.conn
    .prepare(`${MIRROR} and host_id = ? and sync_state <> 'detached' order by rowid`)
    .all(hostId) as MirrorRow[];

export const mirrorOfSession = (db: Reader, hostId: string, hostSessionId: string) =>
  db.conn.prepare(`${MIRROR} and host_id = ? and mirror_of = ?`).get(hostId, hostSessionId) as
    MirrorRow | undefined;

/**
 * The host gave a run its limit once more, so it may spend that much more (R4951). The number of
 * times is the number of answers, the newest included.
 */
export function extendRunCap(tx: WriteTx, runId: string): void {
  tx.conn
    .prepare(
      `update host_runs as h set run_cap_micro_usd = run_cap_micro_usd + run_cap_micro_usd / (
           select count(*) from host_approvals a join host_runs t on t.run_id = a.run_id
            where t.root_run_id = h.run_id and a.outcome = 'applied' and a.answer_json = '"extend"')
        where run_id = (select root_run_id from host_runs where run_id = ?)`,
    )
    .run(runId);
}

/** The first model of the bundle is another one while the own model of the run has a limit. */
export function startsWith(tx: WriteTx, runId: string, modelId: string | undefined): void {
  if (modelId === undefined) return;
  tx.conn
    .prepare(
      'update runs set model_id = @modelId, provider_connection_id = @connection where id = @runId and model_id <> @modelId',
    )
    .run({ runId, modelId, connection: modelId.slice(0, modelId.indexOf(':')) });
}
