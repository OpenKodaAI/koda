import type { HostRuns, HostStop, PendingInput } from '../../engine';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { HostRunsDeps } from './ports';
import type { Owed } from './owed';
import {
  addHostRun,
  hostRun,
  mirrorRow,
  OPEN,
  patchHostRun,
  runsOfSession,
  type HostRunRow,
} from './rows';

/**
 * What waits for a host (L24b §4.6, §5.25): the part of `HostRuns` that only writes rows, in the
 * transaction of the command. What follows on the link starts after the commit.
 */

/** Work on the link. Each does nothing while the link is down: the next one starts with it. */
export interface HostWork {
  /** Sends what waits, as far as the host has places. */
  dispatch(hostId: string): void;
  /** Tells the host what is owed: stops, deletions and closed sessions. */
  deliver(hostId: string): void;
}

const TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/** Sent, and nobody here knows what the host made of it. */
const SENT: ReadonlySet<string> = new Set(['dispatching', 'tombstoned']);

/** Blobs that a bundle names and that nothing else here owns. */
export const bundleOwner = (runId: string) => `bundle:${runId}`;

/**
 * A worker of a run on the same host counts for the tree of its caller there (L24b §5.32). Only the
 * rows of this desktop say so, never the host.
 */
function placeInTree(tx: WriteTx, hostId: string, runId: string) {
  const worker = tx.conn
    .prepare(
      `select h.root_run_id as root, r.start_key as key from runs r
         join host_runs h on h.run_id = r.parent_run_id and h.root_run_id = r.root_run_id
        where r.id = ? and h.host_id = ?`,
    )
    .get(runId, hostId) as { root: string; key: string | null } | undefined;
  if (!worker) return { kind: 'root' as const, root_run_id: runId };
  const callId = worker.key?.slice(worker.key.indexOf(':') + 1) ?? null;
  return { kind: 'worker' as const, root_run_id: worker.root, caller_call_id: callId };
}

export function createOutbox(
  deps: Pick<
    HostRunsDeps,
    'db' | 'clock' | 'ids' | 'cores' | 'files' | 'blobs' | 'meet' | 'completed' | 'over'
  > & {
    /** The kill switch of the host itself is on. */
    isStopped(hostId: string): boolean;
  },
  owed: Owed,
  work: HostWork,
) {
  const { db, clock, cores, files } = deps;

  function dropBundle(tx: WriteTx, runId: string): void {
    const owner = bundleOwner(runId);
    const held = tx.conn
      .prepare(
        "select blob_id, owner_id from blob_refs where owner_kind = 'host_run' and (owner_id = ? or owner_id glob ?)",
      )
      .all(owner, `${owner}:*`) as { blob_id: string; owner_id: string }[];
    for (const { blob_id, owner_id } of held)
      deps.blobs.removeRef(tx, blob_id, { kind: 'host_run', id: owner_id });
  }

  /** The row is over. Nothing of the run is sent any more. */
  function end(tx: WriteTx, row: Pick<HostRunRow, 'run_id' | 'host_id'>, stopped = true): void {
    const { state, input_json: words } = hostRun(tx, row.run_id) ?? {};
    // The words that a cut left are still the user's (see `cut`).
    if (state === 'tombstoned' && words) return over(tx, row, { state: 'rejected' }, stopped);
    files.drop(tx, row.run_id);
    over(tx, row, { state: 'ended', input_json: null }, stopped);
  }

  function over(
    tx: WriteTx,
    row: Pick<HostRunRow, 'run_id' | 'host_id'>,
    patch: { state: 'ended' | 'rejected'; input_json?: null },
    stopped = true,
  ): void {
    deps.over?.(tx, row.run_id, stopped);
    patchHostRun(tx, row.run_id, { ...patch, pending_control: null, ended_at: clock.now() });
    dropBundle(tx, row.run_id);
    tx.afterCommit(() => work.dispatch(row.host_id));
  }

  /** The host may have the run, so it has to hear of its end (L24b §4.6 rule 2). */
  function bury(tx: WriteTx, row: Pick<HostRunRow, 'run_id' | 'host_id'>): void {
    deps.over?.(tx, row.run_id, true);
    patchHostRun(tx, row.run_id, {
      state: 'tombstoned',
      pending_control: 'stop',
      input_json: null,
    });
    files.drop(tx, row.run_id);
    tx.afterCommit(() => {
      work.deliver(row.host_id);
      work.dispatch(row.host_id);
    });
  }

  /**
   * The mirror of the run is cut. A message that its log never showed exists only in this row, so
   * its words stay as one that failed, and the user may send them again (L24b §4.5).
   */
  function cut(tx: WriteTx, row: HostRunRow, there: boolean): void {
    if (!row.input_json) return there ? bury(tx, row) : end(tx, row);
    if (!there) return over(tx, row, { state: 'rejected' });
    deps.over?.(tx, row.run_id, true);
    patchHostRun(tx, row.run_id, { state: 'tombstoned', pending_control: 'stop' });
    tx.afterCommit(() => work.dispatch(row.host_id));
  }

  function go(hostId: string): void {
    if (cores.current(hostId)) work.dispatch(hostId);
    else deps.meet(hostId);
  }

  const port: Pick<
    HostRuns,
    | 'send'
    | 'release'
    | 'pendingInputs'
    | 'deleting'
    | 'stop'
    | 'delete'
    | 'closed'
    | 'shown'
    | 'moved'
  > = {
    send(tx, { runId, hostId, sessionId, input }) {
      addHostRun(tx, {
        ...{ run_id: runId, grants_run_id: runId, ...placeInTree(tx, hostId, runId) },
        ...{ host_id: hostId, session_id: sessionId, state: 'outbox' },
        ...{ input_json: JSON.stringify(input), created_at: clock.now() },
        ...{ dispatched_at: null, ended_at: null },
      });
      tx.afterCommit(() => go(hostId));
    },

    release(tx, runId) {
      const row = hostRun(tx, runId);
      if (row?.state !== 'outbox') return false;
      // Nothing becomes `queued` under a switch (L06 §4.1, R90).
      if (deps.isStopped(row.host_id))
        throw new KodaError('guardrail.killed', { params: { hostId: row.host_id } });
      tx.afterCommit(() => {
        work.dispatch(row.host_id);
        go(row.host_id);
      });
      return true;
    },

    pendingInputs(sessionId) {
      const gone = new Set(port.deleting(sessionId));
      return runsOfSession(db, sessionId).flatMap((row): PendingInput[] => {
        const { input_json: input, state } = row;
        if (!input || gone.has(input.messageId)) return [];
        const failed = !OPEN.has(state);
        return [
          {
            ...{ runId: row.run_id, hostId: row.host_id, input, sentAt: row.created_at },
            state: failed ? 'failed' : cores.current(row.host_id) ? 'sending' : 'waiting',
            ...(failed && row.error_code ? { code: row.error_code } : {}),
          },
        ];
      });
    },

    deleting(sessionId) {
      const mirror = mirrorRow(db, sessionId);
      if (!mirror) return [];
      return owed
        .deletions(mirror.host_id)
        .flatMap(({ session, messageId }) => (session === sessionId ? [messageId] : []));
    },

    stop(tx, runId): HostStop {
      const row = hostRun(tx, runId);
      if (!row || !OPEN.has(row.state)) return 'over';
      if (row.state === 'outbox') {
        end(tx, row);
        return 'cancelled';
      }
      if (row.state === 'dispatching') {
        bury(tx, row);
        return 'cancelled';
      }
      // What the run waits for here is answered before the host hears of the stop.
      deps.over?.(tx, runId, true);
      patchHostRun(tx, runId, { pending_control: 'stop' });
      tx.afterCommit(() => work.deliver(row.host_id));
      return 'asked';
    },

    delete(tx, sessionId, messageId) {
      const mirror = mirrorRow(tx, sessionId);
      if (!mirror) return [];
      const over: string[] = [];
      let carried = false;
      let there = false;
      for (const row of runsOfSession(tx, sessionId)) {
        if (row.input_json?.messageId !== messageId) continue;
        carried = true;
        if (row.state === 'rejected' || row.state === 'tombstoned') {
          patchHostRun(tx, row.run_id, { input_json: null });
          files.drop(tx, row.run_id);
          continue;
        }
        there ||= row.state !== 'outbox';
        if (row.state === 'accepted') continue;
        if (row.state === 'outbox') end(tx, row);
        else bury(tx, row);
        over.push(row.run_id);
      }
      if (carried && !there) return over;
      const controlId = deps.ids.ulid();
      owed.deletion(tx, mirror.host_id, { session: sessionId, messageId, controlId });
      tx.afterCommit(() => work.deliver(mirror.host_id));
      return over;
    },

    closed(tx, sessionId, { delete: remove }) {
      const mirror = mirrorRow(tx, sessionId);
      if (!mirror) return;
      owed.rewound(tx, mirror.host_id, sessionId);
      if (mirror.mirror_of)
        owed.close(tx, mirror.host_id, { session: mirror.mirror_of, delete: remove });
      else if (remove) {
        // The host may have begun one of them, in a session that it has not named yet.
        const sent = runsOfSession(tx, sessionId).filter(({ state }) => SENT.has(state));
        if (sent.length)
          owed.giveUp(
            tx,
            mirror.host_id,
            sent.map(({ run_id }) => run_id),
          );
      }
      tx.afterCommit(() => work.deliver(mirror.host_id));
    },

    shown(tx, sessionId, messageId) {
      for (const row of runsOfSession(tx, sessionId)) {
        if (row.input_json?.messageId !== messageId) continue;
        patchHostRun(tx, row.run_id, { input_json: null });
        files.drop(tx, row.run_id);
      }
    },

    moved(tx, runId, to) {
      if (!TERMINAL.has(to)) return;
      const row = hostRun(tx, runId);
      if (!row || row.state === 'ended' || row.state === 'rejected') return;
      end(tx, row, to === 'cancelled');
      if (to === 'completed') tx.afterCommit(() => deps.completed?.(runId));
    },
  };
  return { port, end, bury, cut, dropBundle };
}
export type Outbox = ReturnType<typeof createOutbox>;
