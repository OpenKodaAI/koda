import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import { asKodaError, KodaError } from '../../kernel';
import type { CoreSession } from '../link/ports';
import type { HostHomeDeps } from './ports';

/**
 * Workers that run on this computer for a caller on a host (L24b §4.9). What the worker said is
 * owed to the host until it has it, over any number of cuts.
 */

export interface DelegationDeps extends Pick<HostHomeDeps, 'db' | 'clock' | 'cores' | 'logger'> {
  workers: {
    /** Undefined while it goes on. */
    result(workerRunId: string): object | undefined;
    stop(tx: WriteTx, workerRunId: string): void;
    /** It is nobody's any more: it goes on when its caller ends. */
    detach(tx: WriteTx, workerRunId: string): void;
  };
}

const RowSchema = z.object({
  call_id: z.string(),
  host_id: z.string(),
  worker_run_id: z.string().nullable(),
  state: z.enum(['running', 'result_owed']),
  detached: z.literal([0, 1]).transform(Boolean),
  result_json: z
    .string()
    .nullable()
    .transform((text) => (text === null ? null : (JSON.parse(text) as unknown))),
  /** The caller can take no answer any more. */
  over: z.literal([0, 1]).transform(Boolean),
  /** It came to its own end. Nobody stopped it. */
  done: z.literal([0, 1]).transform(Boolean),
});
type Row = z.infer<typeof RowSchema>;
const OPEN = `select d.call_id, d.host_id, d.worker_run_id, d.state, d.detached, d.result_json,
    h.run_id is null or h.state not in ('accepted', 'dispatching') or r.status in
      ('completed', 'failed', 'cancelled') as over,
    coalesce(r.status in ('completed', 'failed'), 0) as done
  from host_delegations d left join host_runs h on h.run_id = d.caller_run_id
    left join runs r on r.id = d.caller_run_id
  where d.state <> 'delivered' order by d.created_at, d.rowid`;
/** Its conversation was deleted, and nothing is left to say. */
const GONE = { output: null, untrusted: false, failed: true };

/** Whether `look` ends this worker when its caller is over. */
export function askedByHost(db: Db): (workerRunId: string) => boolean {
  const row = db.conn.prepare(
    "select 1 from host_delegations where worker_run_id = ? and state = 'running' and detached = 0",
  );
  return (workerRunId) => row.get(workerRunId) !== undefined;
}

export function createDelegations(deps: DelegationDeps) {
  const { db, clock, cores, workers } = deps;
  const open = db.conn.prepare(OPEN);
  const rows = () => z.array(RowSchema).parse(open.all());

  function owe(tx: WriteTx, callId: string, result: unknown): void {
    tx.conn
      .prepare(
        "update host_delegations set state = 'result_owed', result_json = ? where call_id = ? and state = 'running'",
      )
      .run(JSON.stringify(result), callId);
  }
  function delivered(tx: WriteTx, callId: string): void {
    tx.conn
      .prepare(
        "update host_delegations set state = 'delivered', delivered_at = ? where call_id = ? and state = 'result_owed'",
      )
      .run(clock.now(), callId);
  }

  const through = new WeakSet<CoreSession>();
  /**
   * A caller that ended while its host was away may have gone on without its worker. It says so with
   * the replay of the call, so its worker is let be until the backlog is through (R4982).
   */
  function mayGoOn({ host_id: hostId, done }: Row): boolean {
    if (!done) return false;
    const session = cores.current(hostId);
    if (session && through.has(session)) return false;
    session?.ready.then(
      () => {
        if (through.has(session)) return;
        through.add(session);
        look();
      },
      () => undefined,
    );
    return true;
  }

  /** Table of §4.9, for everything that ended since the last look. */
  function look(): void {
    const due = rows().flatMap((row): { row: Row; result?: object }[] => {
      if (row.state === 'result_owed') return row.over ? [{ row }] : [];
      const { worker_run_id: worker } = row;
      const result = worker === null ? GONE : workers.result(worker);
      if (result) return [{ row, result }];
      return row.over && !row.detached && !mayGoOn(row) ? [{ row }] : [];
    });
    if (due.length === 0) return;
    db.write((tx) => {
      for (const { row, result } of due) {
        if (result) owe(tx, row.call_id, result);
        else if (row.state === 'running' && row.worker_run_id !== null)
          workers.stop(tx, row.worker_run_id);
        // The card and the notice of a detached worker are this computer's own (L19 §5.4).
        if (row.over && (result || row.state === 'result_owed')) delivered(tx, row.call_id);
      }
    });
    for (const hostId of new Set(due.map(({ row }) => row.host_id))) {
      const session = cores.current(hostId);
      if (session)
        session.ready
          .then(() => deliver(session))
          // The next link starts with what is owed.
          .catch((error: unknown) => {
            if (!session.signal.aborted)
              deps.logger.warn('a worker result did not get to its host', {
                hostId,
                code: asKodaError(error).code,
              });
          });
    }
  }

  const sending = new Map<string, Promise<void>>();
  async function send(session: CoreSession): Promise<void> {
    for (const row of rows()) {
      if (row.host_id !== session.hostId || row.state !== 'result_owed') continue;
      if (session.signal.aborted) throw new KodaError('host.offline');
      await session.call.hostlink.workers.result({
        callId: row.call_id,
        workerRunId: (row.worker_run_id ?? '') as `run_${string}`,
        result: row.result_json as never,
      });
      db.write((tx) => delivered(tx, row.call_id));
    }
  }
  function deliver(session: CoreSession): Promise<void> {
    const before = sending.get(session.hostId) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(() => send(session));
    sending.set(session.hostId, next);
    return next;
  }

  cores.step({ number: 9, name: 'results of workers here', run: deliver });
  return {
    look,
    detach(tx: WriteTx, hostId: string, callId: string): void {
      const worker: unknown = tx.conn
        .prepare(
          `update host_delegations set detached = 1
            where call_id = ? and host_id = ? and detached = 0 returning worker_run_id`,
        )
        .pluck()
        .get(callId, hostId);
      if (typeof worker === 'string') workers.detach(tx, worker);
    },
    add(
      tx: WriteTx,
      row: {
        callId: string;
        hostId: string;
        rootRunId: string;
        callerRunId: string;
        workerRunId: string;
        detached: boolean;
      },
    ): void {
      const known = tx.conn
        .prepare('select host_id from host_delegations where call_id = ?')
        .pluck()
        .get(row.callId);
      // The names of calls come from outside, and this one is taken by another host.
      if (known !== undefined) throw new KodaError('rpc.forbidden');
      tx.conn
        .prepare(
          `insert into host_delegations (call_id, host_id, root_run_id, caller_run_id,
             worker_run_id, state, detached, created_at)
           values (@callId, @hostId, @rootRunId, @callerRunId, @workerRunId, 'running', @detached,
             @at)`,
        )
        .run({ ...row, detached: row.detached ? 1 : 0, at: clock.now() });
    },
  };
}
export type Delegations = ReturnType<typeof createDelegations>;
