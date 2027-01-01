import { publishEvent, type WriteTx } from '../../db';
import type { HostRunsDeps, CutReason } from './ports';
import type { LeaveReason } from '../registry/deps';
import type { Outbox, HostWork } from './outbox';
import type { Owed } from './owed';
import { mirrorRow, mirrorsOf, OPEN, runsOfHost, runsOfSession } from './rows';

/**
 * The end of a mirror and of everything in it (L24b §4.5). The runs of a mirror that is cut end
 * here in the same transaction. Where the host may still have them, it is told to stop them.
 */

/** The database that held the session is another one, or gone. Nobody is left to tell. */
const GONE: ReadonlySet<CutReason> = new Set([
  'data_dir_changed',
  'namespace_reset',
  'host_removed',
]);

export const CUT_CODE = 'host.mirror_invalid';

export function createSettling(
  deps: Pick<HostRunsDeps, 'db' | 'publisher' | 'mirrors'>,
  {
    outbox,
    owed,
    work,
    detached,
  }: {
    outbox: Outbox;
    owed: Owed;
    work: HostWork;
    /** What else waits for something of this session ends with it. */
    detached(tx: WriteTx, sessionId: string): void;
  },
) {
  function changed(
    tx: WriteTx,
    session: { id: string; host_id: string; sync_state: string },
    to: 'live' | 'behind' | 'detached',
    reason?: CutReason,
  ): void {
    publishEvent(
      deps.publisher,
      tx,
      'host.mirror_state_changed',
      'system',
      {
        sessionId: session.id as `ses_${string}`,
        ...{ from: session.sync_state, to },
        ...(reason ? { reason } : {}),
      },
      { entityKind: 'host', entityId: session.host_id },
    );
  }

  function cut(tx: WriteTx, sessionId: string, reason: CutReason): boolean {
    const mirror = mirrorRow(tx, sessionId);
    if (!mirror || mirror.sync_state === 'detached') return false;
    const gone = GONE.has(reason);
    for (const row of runsOfSession(tx, sessionId)) {
      if (row.state === 'tombstoned' && gone) outbox.end(tx, row);
      if (OPEN.has(row.state)) outbox.cut(tx, row, !gone && row.state !== 'outbox');
    }
    detached(tx, sessionId);
    deps.mirrors.detach(tx, sessionId, CUT_CODE);
    if (!gone && mirror.mirror_of)
      owed.close(tx, mirror.host_id, { session: mirror.mirror_of, delete: false });
    changed(tx, mirror, 'detached', reason);
    tx.afterCommit(() => work.deliver(mirror.host_id));
    return true;
  }

  return {
    cut,

    /** Whether the copy of a session has all that its host has. */
    synced(tx: WriteTx, sessionId: string, state: 'live' | 'behind'): void {
      const mirror = mirrorRow(tx, sessionId);
      if (mirror && deps.mirrors.synced(tx, sessionId, state)) changed(tx, mirror, state);
    },

    /** The link is gone: from now on the host may know more than this desktop. */
    behind(tx: WriteTx, hostId: string): void {
      for (const mirror of mirrorsOf(tx, hostId))
        if (mirror.sync_state === 'live') this.synced(tx, mirror.id, 'behind');
    },

    /**
     * The host has another database (L24b §5.28 step 1). A mirror that it never answered for keeps
     * what waits in it, and goes to the new one.
     */
    renewed(tx: WriteTx, hostId: string): void {
      for (const { id, mirror_of } of mirrorsOf(tx, hostId))
        if (mirror_of) cut(tx, id, 'data_dir_changed');
      for (const row of runsOfHost(tx, hostId, ['tombstoned'])) outbox.end(tx, row);
    },

    /**
     * This desktop left the host, gave itself another name there, or works there without a Core from
     * now on. That Core may come back, so only then something stays owed to it.
     */
    left(tx: WriteTx, hostId: string, reason: LeaveReason): void {
      for (const { id } of mirrorsOf(tx, hostId)) cut(tx, id, reason);
      if (!GONE.has(reason)) return;
      for (const row of runsOfHost(tx, hostId, ['tombstoned'])) outbox.end(tx, row);
    },
  };
}
export type Settling = ReturnType<typeof createSettling>;
