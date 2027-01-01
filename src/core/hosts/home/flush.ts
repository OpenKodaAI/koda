import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { KodaError } from '../../kernel';
import type { CoreSession } from '../link/ports';
import { page } from '../link/steps';
import type { HostHomeDeps } from './ports';

/**
 * Reconnect step 6 (L24b §5.19, §5.28): the host sends what it kept while it was alone, a page at a
 * time. Both sides forget by one number: what the host has the answers of, and what this desktop has
 * read of that. No list of names travels, so a page is small after any absence.
 */

/** A host that keeps a call for a fault here is asked again after this. */
const AGAIN_MS = 60_000;

export function createFlush(
  deps: Pick<HostHomeDeps, 'db' | 'clock' | 'sync' | 'headers' | 'forget'>,
) {
  const { db, sync } = deps;
  const running = new Map<string, Promise<void>>();

  async function all(session: CoreSession): Promise<void> {
    const { hostId } = session;
    for (;;) {
      // A run that the host began meanwhile has its row here before a call of it arrives.
      await deps.headers(hostId);
      const acked = sync.get(hostId).deferred_acked_seq;
      const { replayed, remaining, storedThrough } = await page(() =>
        session.call.hostlink.deferred.flush(
          { limit: LINK_LIMITS.flushPage, ackedSeq: acked },
          { context: { timeoutMs: LINK_LIMITS.flushPage * LINK_LIMITS.flushMsPerCall } },
        ),
      );
      if (session.signal.aborted) throw new KodaError('host.offline');
      const through = Math.max(acked, storedThrough);
      db.write((tx) => {
        if (through > acked) sync.set(tx, hostId, { deferred_acked_seq: through });
        // Also what a person has decided since the host had the answer.
        deps.forget(tx, hostId, through);
      });
      if (remaining === 0) return;
      // The first call that is left had a fault here. The link and everything else go on.
      if (replayed === 0 || through === acked) return again(session);
    }
  }

  function again(session: CoreSession): void {
    const cancel = deps.clock.setTimer(AGAIN_MS, () => {
      void run(session).catch(() => undefined);
    });
    session.signal.addEventListener('abort', cancel, { once: true });
  }

  /** One at a time for each host. A second caller waits for the one that is at work. */
  function run(session: CoreSession): Promise<void> {
    const before = running.get(session.hostId) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(() => all(session));
    running.set(session.hostId, next);
    return next;
  }
  return { run };
}
