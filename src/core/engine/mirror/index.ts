import type { Id } from '@koda/contracts/ids';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { requireRun } from '../runs/rows';
import { activeSession } from '../sessions/sessions';
import { adoptChild, type ChildRun } from './adopt';
import { adoptInstalled, type InstalledRun } from './adopt-installed';
import { adoptWorker, type ChildWorker } from './adopt-worker';
import { createMirrorPages } from './apply';
import { detachMirror } from './detach';
import { mirrorFor, openNext } from './open';
import { wentBack } from './rewind';
import { moveMirrored, type MirroredMove } from './state';
import type { MirrorPage } from './ports';
import { publishPending } from './view';

export type * from './ports';

/** What the owner of the link to a host does to the mirrors (L24b §4.5, §5.16). */
export function createMirrors(ctx: EngineCtx) {
  const applyIn = createMirrorPages(ctx);
  return {
    apply: (page: MirrorPage) => ctx.db.write((tx) => applyIn(tx, page)),
    applyIn,
    /** A step of a run that the log of the host does not tell, because the run is not there. */
    move: (tx: WriteTx, runId: string, move: MirroredMove) =>
      moveMirrored(ctx, tx, requireRun(tx, runId), move),
    /** The row of a run that began there inside one of this mirror. */
    adopt: (tx: WriteTx, child: ChildRun) => adoptChild(ctx, tx, child),
    /** The same for a worker with a session of its own. It returns the mirror of that session. */
    adoptWorker: (tx: WriteTx, child: ChildWorker) => adoptWorker(ctx, tx, child),
    /** The same for a run of an installed automation. */
    adoptInstalled: (tx: WriteTx, run: InstalledRun) => adoptInstalled(ctx, tx, run),
    detach: (tx: WriteTx, sessionId: string, code: string) =>
      detachMirror(ctx, tx, sessionId, code),
    /**
     * The next session of a conversation, which goes on from the mirror that was cut. Where the
     * host has no Core any more, this Core does the work there itself.
     */
    reopen(tx: WriteTx, conversationId: string): Id<'ses'> | undefined {
      const principal = 'local-desktop';
      const mirror = mirrorFor(ctx, tx, conversationId, principal, { again: true });
      if (mirror) return mirror.id as Id<'ses'>;
      const current = activeSession(tx, conversationId);
      if (current?.sync_state !== 'detached') return;
      return openNext(ctx, tx, { conversationId, principal, current });
    },
    /** The host went back in a session, and nobody here has heard its answer. */
    wentBack: (tx: WriteTx, back: Parameters<typeof wentBack>[2]) => wentBack(ctx, tx, back),
    /** Whether the copy has all that the host has (L24b §4.5). */
    synced(tx: WriteTx, sessionId: string, state: 'live' | 'behind'): boolean {
      const row = tx.conn
        .prepare(
          `update sessions set sync_state = ? where id = ? and sync_state in ('live', 'behind')
             and sync_state <> ? returning conversation_id`,
        )
        .pluck()
        .get(state, sessionId, state) as string | undefined;
      if (row !== undefined) ctx.touch(tx, row);
      return row !== undefined;
    },
    /** What waits for the host has changed. */
    changed: (tx: WriteTx, sessionId: string) => publishPending(ctx, tx, sessionId),
  };
}

export type Mirrors = ReturnType<typeof createMirrors>;
