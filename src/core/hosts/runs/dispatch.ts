import type { WriteTx } from '../../db';
import { asKodaError, KodaError } from '../../kernel';
import { BadAnswer } from '../../link';
import type { CoreSession } from '../link/ports';
import type { LinkBytes } from './bytes';
import type { Bundles } from './bundles';
import { isTransport } from './link';
import type { HostKillSwitch } from './kill-switch';
import type { LocalModelWays } from './local-models';
import type { Outbox } from './outbox';
import type { Owed } from './owed';
import type { HostRunsDeps } from './ports';
import {
  AT_WORK,
  hostRun,
  mirrorOfSession,
  mirrorRow,
  patchHostRun,
  runsOfHost,
  type HostRunRow,
} from './rows';
import { createPlaces } from './places';
import type { Settling } from './settle';

/**
 * Sends the runs that wait for a host (L24b §4.6, §5.25). One at a time and in the order they were
 * made, so a message never overtakes the one before it. The row is written before the call: a Core
 * that stops in between asks again with the same name and the same bytes.
 */

type StartAnswer = Awaited<ReturnType<CoreSession['call']['hostlink']['runs']['start']>>;

export interface DispatchParts {
  bundles: Bundles;
  bytes: LinkBytes;
  outbox: Outbox;
  owed: Pick<Owed, 'rewound'>;
  settling: Settling;
  local: LocalModelWays;
  credentials(session: CoreSession, runId: string): Promise<void>;
  /** The switch of this desktop, and the one of the host itself (L24b §5.26). */
  kill: Pick<HostKillSwitch, 'refused' | 'isStopped'>;
}

export function createDispatch(
  deps: Pick<HostRunsDeps, 'db' | 'clock' | 'logger' | 'mirrors' | 'concurrency' | 'cores'>,
  { bundles, bytes, outbox, owed, settling, local, credentials, kill }: DispatchParts,
) {
  const { db, clock, mirrors } = deps;
  const places = createPlaces(db);

  function fail(tx: WriteTx, runId: string, code: string): void {
    mirrors.move(tx, runId, {
      ...{ to: 'failed', errorCode: code, at: clock.now(), principal: 'system' },
    });
  }

  /** The host does not take it. The message stays, with a way to send it again. */
  function reject(runId: string, code: string): void {
    db.write((tx) => {
      const row = hostRun(tx, runId);
      if (!row || (row.state !== 'outbox' && row.state !== 'dispatching')) return;
      patchHostRun(tx, runId, { state: 'rejected', ended_at: clock.now() });
      outbox.dropBundle(tx, runId);
      fail(tx, runId, code);
      mirrors.changed(tx, row.session_id);
    });
  }

  function accept(runId: string, sha256: string, answer: StartAnswer): boolean {
    return db.write((tx) => {
      const row = hostRun(tx, runId);
      const mirror = row && mirrorRow(tx, row.session_id);
      if (!row || !mirror || mirror.sync_state === 'detached') return false;
      if (!openedAs(tx, row, answer.hostSessionId)) return false;
      if (row.state !== 'dispatching') return false;
      if (answer.bundleSha256 !== sha256) {
        // The host runs something else under this name (L24b §4.6 rule 1).
        outbox.bury(tx, row);
        fail(tx, runId, 'host.bundle_mismatch');
        return false;
      }
      patchHostRun(tx, runId, { state: 'accepted', dispatched_at: clock.now() });
      // The session goes on, so the host does not go back in it any more.
      owed.rewound(tx, row.host_id, row.session_id);
      return true;
    });
  }

  /** The first answer names the session of the host. It never changes after that. */
  function openedAs(
    tx: WriteTx,
    row: { host_id: string; session_id: string },
    hostSessionId: string,
  ): boolean {
    const known = mirrorRow(tx, row.session_id)?.mirror_of;
    if (known === hostSessionId) return true;
    if (known || mirrorOfSession(tx, row.host_id, hostSessionId)) {
      settling.cut(tx, row.session_id, 'foreign_id');
      return false;
    }
    tx.conn
      .prepare('update sessions set mirror_of = ? where id = ?')
      .run(hostSessionId, row.session_id);
    return true;
  }

  /**
   * The kill switch was engaged while the run was on its way. The host refused it before it wrote
   * anything down, so it waits like every other one, with the bundle that it has (L24b §5.25).
   */
  function waitsAgain(runId: string): void {
    db.write((tx) => {
      if (hostRun(tx, runId)?.state === 'dispatching') patchHostRun(tx, runId, { state: 'outbox' });
    });
  }

  function refused(runId: string, sessionId: string, error: unknown): void {
    const { code } = asKodaError(error);
    if (error instanceof BadAnswer || code === 'host.run_tombstoned')
      return db.write((tx) => {
        const row = hostRun(tx, runId);
        if (row?.state !== 'dispatching') return;
        if (error instanceof BadAnswer) outbox.bury(tx, row);
        else outbox.end(tx, row);
        fail(tx, runId, error instanceof BadAnswer ? 'host.mirror_invalid' : code);
      });
    if (code === 'session.not_found')
      return db.write((tx) => void settling.cut(tx, sessionId, 'session_unknown'));
    reject(runId, code);
  }

  /** Sends one run. It throws only when the link broke. True: the kill switch kept it here. */
  async function start(session: CoreSession, runId: string): Promise<boolean> {
    const row = hostRun(db, runId);
    if (!row || (row.state !== 'outbox' && row.state !== 'dispatching')) return false;
    let sha256: string | null;
    let bundle;
    let files;
    try {
      bundle = await bundles.of(row);
      files = await bundles.filesOf(bundle);
      sha256 = hostRun(db, runId)?.bundle_sha256 ?? null;
    } catch (error) {
      const { code } = asKodaError(error);
      if (code === 'host.offline') {
        // Its bundle needs the host. It is made when the host is there again.
        session.drop();
        throw error;
      }
      if (code === 'core.internal') deps.logger.error('no bundle for a run', { runId, error });
      reject(runId, code);
      return false;
    }
    try {
      await bytes.push(session, files);
      if (session.signal.aborted) throw new KodaError('host.offline');
      const sends = db.write((tx) => {
        const now = hostRun(tx, runId);
        if (!now || (now.state !== 'outbox' && now.state !== 'dispatching')) return false;
        patchHostRun(tx, runId, {
          state: 'dispatching',
          start_sent_at: now.start_sent_at ?? clock.now(),
        });
        return true;
      });
      if (!sends || sha256 === null) return false;
      // The host asks its models before it takes the run.
      await local.settle(session);
      const answer = await session.call.hostlink.runs.start({ bundle });
      if (accept(runId, sha256, answer)) await credentials(session, runId);
    } catch (error) {
      if (isTransport(error)) throw error;
      if (asKodaError(error).code === 'guardrail.killed') {
        waitsAgain(runId);
        return true;
      }
      refused(runId, row.session_id, error);
    }
    return false;
  }

  /**
   * Sends what fits. A host that refuses for the switch of this desktop, which is off, is told so
   * and asked once more. One that refuses for its own is not asked again (R5431).
   */
  async function send(session: CoreSession): Promise<void> {
    let told = false;
    for (let id = next(session.hostId); id; id = next(session.hostId)) {
      if (!(await start(session, id))) continue;
      if (kill.isStopped(session.hostId) || told) return;
      told = await kill.refused(session);
      if (!told) return;
    }
  }

  /** What a host never got is stopped here. Only a person lets it go on (L06 §4.1, R90). */
  function pause(hostId: string): void {
    const open = runsOfHost(db, hostId, ['outbox']).filter(({ status }) => status !== 'paused');
    if (!open.length) return;
    db.write((tx) => {
      for (const { run_id } of open)
        mirrors.move(tx, run_id, { to: 'paused', at: clock.now(), principal: 'system' });
      for (const id of new Set(open.map((row) => row.session_id))) mirrors.changed(tx, id);
    });
  }

  /** The runs that wait say why: for the host, or for a place on it (L24b §5.11). */
  function waits(hostId: string): void {
    if (kill.isStopped(hostId)) return pause(hostId);
    const up = deps.cores.current(hostId) !== undefined;
    const fits = places(hostId, deps.concurrency(hostId));
    const full = (row: HostRunRow) => row.state === 'outbox' && !fits(row.run_id);
    const waiting = runsOfHost(db, hostId, ['outbox', 'dispatching']).filter((row) => {
      if (row.status === 'paused') return false;
      const reason = !up ? 'offline' : full(row) ? 'task-limit' : null;
      return reason === null ? row.status === 'held' : row.hold_reason !== reason;
    });
    if (!waiting.length) return;
    db.write((tx) => {
      for (const row of waiting)
        mirrors.move(tx, row.run_id, {
          ...(up && !full(row)
            ? { to: 'queued' as const }
            : {
                to: 'held' as const,
                holdReason: up ? ('task-limit' as const) : ('offline' as const),
              }),
          ...{ at: clock.now(), principal: 'system' },
        });
      for (const id of new Set(waiting.map((row) => row.session_id))) mirrors.changed(tx, id);
    });
  }

  function next(hostId: string): string | undefined {
    // An engaged kill switch leaves them where they are (L24b §5.25).
    if (kill.isStopped(hostId)) return undefined;
    const busy = runsOfHost(db, hostId, AT_WORK);
    const fits = places(hostId, deps.concurrency(hostId));
    // A session waits while the host has not answered for the run before.
    const open = new Set(
      busy.filter(({ state }) => state === 'dispatching').map(({ session_id }) => session_id),
    );
    return runsOfHost(db, hostId, ['outbox']).find(({ run_id, session_id, status }) => {
      // The next message of a session does not overtake one that is paused.
      if (status === 'paused') open.add(session_id);
      return !open.has(session_id) && fits(run_id);
    })?.run_id;
  }

  const turns = new Map<string, { again: boolean }>();
  return {
    waits,
    openedAs,
    /** Reconnect step 7: what was sent and never answered. */
    async resend(session: CoreSession): Promise<void> {
      for (const { run_id } of runsOfHost(db, session.hostId, ['dispatching']))
        if (kill.isStopped(session.hostId)) waitsAgain(run_id);
        else if (await start(session, run_id)) await kill.refused(session);
    },
    /** Sends until nothing waits or the host is full. A second caller only asks for one more look. */
    async run(session: CoreSession): Promise<void> {
      const { hostId } = session;
      const turn = turns.get(hostId);
      if (turn) {
        turn.again = true;
        return;
      }
      const mine = { again: false };
      turns.set(hostId, mine);
      try {
        for (;;) {
          mine.again = false;
          await send(session);
          waits(hostId);
          await local.settle(session);
          if (!mine.again) return;
        }
      } finally {
        turns.delete(hostId);
      }
    },
  };
}
export type Dispatch = ReturnType<typeof createDispatch>;
