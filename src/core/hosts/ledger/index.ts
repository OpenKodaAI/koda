import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { writeInSlices } from '../../db';
import { KodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import type { CoreSession } from '../link/ports';
import { page as retried } from '../link/steps';
import type { LedgerDeps, SessionEventInput } from './ports';

export { createCommittedSpend, type TreeSpend } from './committed';
export { createEnvelopeBook, createEnvelopeSpend, shareOf, type EnvelopeBook } from './envelopes';
export type * from './ports';

/**
 * Brings what a host spent into the ledger of this desktop (L21 §5.12, L24b §5.16). The cursor
 * moves after the whole page is here, and a page that comes twice changes no sum (R5683).
 */
export function createLedgerPull(
  { db, clock, logger, sync, mirrorUsage }: LedgerDeps,
  /** The runs of the host first: an amount belongs to one of them. */
  readRuns: (session: CoreSession) => Promise<void>,
) {
  const turns = createKeyedMutex();
  /** What each link has said about the head of its ledger. A new link is always asked. */
  const seen = new WeakMap<CoreSession, number>();
  const known = db.conn.prepare('select 1 from usage_events where id = ?');

  /** False: some rows did not find their run. The others stay, and the cursor waits for these. */
  async function store(
    { hostId, signal }: CoreSession,
    { rows, cursor }: { rows: readonly unknown[]; cursor: string | null },
    last: boolean,
  ): Promise<boolean> {
    const sum = { unknown: 0, refused: 0 };
    const before = () => {
      if (signal.aborted) throw new KodaError('host.offline');
    };
    await writeInSlices(
      { db, clock },
      rows,
      (tx, row) => {
        const { unknown, refused } = mirrorUsage(tx, hostId, [row], { last, quiet: true });
        sum.unknown += unknown;
        sum.refused += refused;
      },
      { before },
    );
    // One line for a page. A host decides how many rows are wrong.
    if (sum.refused > 0)
      logger.warn('usage of a host refused', {
        ...{ code: 'usage.mirror_invalid', hostId, rows: sum.refused },
      });
    if (sum.unknown > 0) return false;
    if (cursor !== null) db.write((tx) => sync.set(tx, hostId, { usage_cursor: cursor }));
    return true;
  }

  async function read(session: CoreSession): Promise<void> {
    const { hostId, call, signal } = session;
    for (;;) {
      const cursor = sync.get(hostId).usage_cursor ?? undefined;
      const limit = LINK_LIMITS.usagePage;
      const page = await retried(() =>
        call.hostlink.usage.after({ ...(cursor === undefined ? {} : { cursor }), limit }),
      );
      if (signal.aborted) throw new KodaError('host.offline');
      if (!(await store(session, page, false))) {
        await readRuns(session);
        await store(session, page, true);
      }
      if (page.rows.length < limit || page.cursor === null || page.cursor === cursor) return;
    }
  }

  return {
    /** Everything that the host has by now. */
    all: (session: CoreSession): Promise<void> => turns.run(session.hostId, () => read(session)),
    /** The head of the ledger there, from the stream of the host. */
    follow: (session: CoreSession, head: number): Promise<void> =>
      turns.run(session.hostId, async () => {
        if (seen.get(session) === head) return;
        await read(session);
        seen.set(session, head);
      }),
    /**
     * An event of a log names an amount. It is taken before the event, so a run never looks
     * finished here while its money is still on the way.
     */
    before: (session: CoreSession, events: readonly SessionEventInput[]): Promise<void> => {
      const missing = () =>
        events.some(({ type, payload }) => {
          if (type !== 'usage.recorded') return false;
          const { usageEventId } = payload as { usageEventId?: unknown };
          return typeof usageEventId === 'string' && !known.get(usageEventId);
        });
      return turns.run(session.hostId, async () => {
        if (missing()) await read(session);
      });
    },
  };
}
export type LedgerPull = ReturnType<typeof createLedgerPull>;
