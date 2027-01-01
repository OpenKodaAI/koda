import { writeInSlices } from '../../db';
import { asKodaError, KodaError } from '../../kernel';
import { BadAnswer } from '../../link';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { createKeyedMutex } from '../../storage';
import type { LedgerPull } from '../ledger';
import type { CoreSession, HostCalls } from '../link/ports';
import { page as retried } from '../link/steps';
import type { HostRunsDeps } from './ports';
import { mirrorRow } from './rows';
import type { Settling } from './settle';

type Page = Awaited<ReturnType<HostCalls['hostlink']['sessions']['events']>>;
interface Read {
  sessionId: string;
  hostSessionId: string;
  after: number;
  page: Page;
}
interface Applied extends Read {
  seq: number;
  more: boolean;
}

/** Logs that are read side by side. Each has one page of at most `eventsPage` on the way. */
export const LOGS_AT_ONCE = 16;

const firstError = (results: readonly PromiseSettledResult<unknown>[]): unknown =>
  results.find((one) => one.status === 'rejected')?.reason;

/**
 * Reads the logs of a host into their mirrors (L24b §5.16). One page after the other and one reader
 * for each mirror: a page that does not follow the last one is refused as a whole. Pages of several
 * mirrors share a transaction, and a cut lies between two pages (R5683).
 */
export function createPull(
  { db, clock, mirrors, logger }: Pick<HostRunsDeps, 'db' | 'clock' | 'mirrors' | 'logger'>,
  { settling, ledger }: { settling: Settling; ledger: LedgerPull },
) {
  const turns = createKeyedMutex();

  function cut(sessionId: string, reason: Parameters<Settling['cut']>[2], detail?: string): void {
    logger.warn('the copy of a session was cut from its host', { sessionId, reason, detail });
    db.write((tx) => void settling.cut(tx, sessionId, reason));
  }

  /** The next page. Undefined when the mirror follows its host no more. */
  async function read(session: CoreSession, sessionId: string): Promise<Read | undefined> {
    const mirror = mirrorRow(db, sessionId);
    if (!mirror?.mirror_of || mirror.sync_state === 'detached') return undefined;
    const { last_seq: after, mirror_of: hostSessionId } = mirror;
    const { events } = session.call.hostlink.sessions;
    try {
      const limit = LINK_LIMITS.eventsPage;
      const page = await retried(() => events({ hostSessionId, after, limit }));
      return { sessionId, hostSessionId, after, page };
    } catch (error) {
      if (session.signal.aborted) throw error;
      const { code } = asKodaError(error);
      if (error instanceof BadAnswer) cut(sessionId, 'invalid_page');
      else if (code === 'session.not_found') cut(sessionId, 'session_unknown');
      else throw error;
      return undefined;
    }
  }

  /** One page of each of these. It returns the mirrors whose host had more. */
  async function step(session: CoreSession, ids: readonly string[]): Promise<string[]> {
    const connected = () => {
      if (session.signal.aborted) throw new KodaError('host.offline');
    };
    const answers = await Promise.allSettled(ids.map((id) => read(session, id)));
    connected();
    const pages = answers.flatMap((one) => (one.status === 'fulfilled' && one.value) || []);
    await ledger.before(
      session,
      pages.flatMap(({ page }) => page.events),
    );

    const applied: Applied[] = [];
    const refusals: (() => void)[] = [];
    let failure: { error: unknown } | undefined;
    await writeInSlices(
      { db, clock },
      pages,
      (tx, one) => {
        const { sessionId, after, page } = one;
        const { events, skipped, lastSeq } = page;
        // It was deleted or cut while the page was on its way.
        const mirror = mirrorRow(tx, sessionId);
        if (!mirror || mirror.sync_state === 'detached') return;
        if (!events.length && !skipped.length) {
          if (lastSeq === after && !page.more) settling.synced(tx, sessionId, 'live');
          else {
            const detail = `the log ends at ${lastSeq} and ${after} is here`;
            refusals.push(() => cut(sessionId, 'invalid_page', detail));
          }
          return;
        }
        const { hostId } = session;
        const result = mirrors.applyIn(tx, { sessionId, hostId, events, skipped });
        if (result.refused) {
          const { refused, detail } = result;
          refusals.push(() => cut(sessionId, refused, detail));
          return;
        }
        const more = page.more || result.lastSeq < lastSeq;
        // With the page: a Core that ends after it knows that the copy is whole.
        if (!more) settling.synced(tx, sessionId, 'live');
        tx.afterCommit(() => applied.push({ ...one, seq: result.lastSeq, more }));
      },
      {
        before: connected,
        weight: ({ page }) => Math.max(1, page.events.length),
        // The logs of the others go on, and the error is told afterwards.
        failed: (_, error) => (failure ??= { error }),
      },
    );
    for (const refuse of refusals) refuse();
    // The host needs these to let go of what it keeps. One that is lost comes with the next page.
    const { ack } = session.call.hostlink.sessions;
    const acks = await Promise.allSettled(
      applied.map(({ hostSessionId, seq }) => ack({ hostSessionId, seq })),
    );
    const error = failure?.error ?? firstError(answers) ?? firstError(acks);
    if (error !== undefined) throw error;
    return applied.flatMap(({ sessionId, more }) => (more ? [sessionId] : []));
  }

  /** Nobody else reads these logs meanwhile. In one order, so that two readers never wait in a ring. */
  function alone(ids: readonly string[], work: () => Promise<void>): Promise<void> {
    return [...ids]
      .sort()
      .reduce<() => Promise<void>>((inner, id) => () => turns.run(id, inner), work)();
  }

  async function toHeads(session: CoreSession, sessionIds: readonly string[]): Promise<void> {
    const ids = [...new Set(sessionIds)];
    for (let at = 0; at < ids.length; at += LOGS_AT_ONCE) {
      const some = ids.slice(at, at + LOGS_AT_ONCE);
      await alone(some, async () => {
        for (let left = some; left.length > 0;) left = await step(session, left);
      });
    }
  }

  return {
    toHeads,
    toHead: (session: CoreSession, sessionId: string) => toHeads(session, [sessionId]),
  };
}
export type Pull = ReturnType<typeof createPull>;
