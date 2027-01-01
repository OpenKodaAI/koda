import type { SESSION_USAGE_STATUSES, SessionUsageRow } from '@koda/contracts/entities/reports';
import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError, toIso } from '../../kernel';
import { sessionsRead, type SessionTotals } from '../reads/sessions';
import type { ReportsDeps, SessionFact } from '../report-ports';
import { REPORT_TIMEOUT_MS, filterOf, type ReportQuery } from './filter';
import { periodsOf } from './range';
import { usd } from './views';

/** The sessions of a report, newest first (L21 §5.9.6). */

export type SessionQuery = ReportQuery & {
  status?: (typeof SESSION_USAGE_STATUSES)[number] | undefined;
  /** Part of the title. */
  query?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
};

/** One question to the engine names at most this many sessions. */
const BATCH = 100;
const PAGE = 50;

function decode(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const id = idSchema('ses').safeParse(Buffer.from(cursor, 'base64url').toString());
  if (!id.success) throw new KodaError('rpc.invalid_input', { detail: 'cursor' });
  return id.data;
}

function viewOf({ id, tally, modelId }: SessionTotals, fact: SessionFact): SessionUsageRow {
  return {
    id: idSchema('ses').parse(id),
    title: fact.title,
    agentId: fact.agentId === null ? null : idSchema('agt').parse(fact.agentId),
    modelId,
    startedAt: toIso(fact.startedAt),
    durationSeconds: fact.activeSeconds,
    tokens: tally.tokens,
    billedUsd: usd(tally.billed),
    equivalentUsd: usd(tally.equivalent),
    status: fact.status,
  };
}

export function createSessionPages({ readers, clock, sessions, bounds }: ReportsDeps) {
  return async (query: SessionQuery, signal?: AbortSignal) => {
    const started = clock.now();
    const { current } = periodsOf(query.range, started, bounds().zone);
    const words = query.query?.trim().toLowerCase() ?? '';
    const wanted = (fact: SessionFact) =>
      (query.status === undefined || fact.status === query.status) &&
      (words === '' || fact.title.toLowerCase().includes(words));
    const limit = query.limit ?? PAGE;
    const items: SessionUsageRow[] = [];
    let before = decode(query.cursor);
    for (;;) {
      const batch = await readers.read(
        sessionsRead,
        {
          span: { from: current.from, to: current.to },
          filter: filterOf(query),
          before,
          limit: BATCH,
        },
        {
          signal,
          timeoutMs: Math.max(1, REPORT_TIMEOUT_MS - (clock.now() - started)),
          timeoutCode: 'usage.report_timeout',
        },
      );
      // The ledger also has the sessions of conversations that were deleted.
      const facts = sessions.sessions(
        batch.map(({ id }) => id),
        clock.now(),
      );
      for (const row of batch) {
        const fact = facts.get(row.id);
        if (!fact || !wanted(fact)) continue;
        const last = items.at(-1);
        if (items.length === limit && last)
          return { items, nextCursor: Buffer.from(last.id).toString('base64url') };
        items.push(viewOf(row, fact));
      }
      const end = batch.at(-1);
      if (!end || batch.length < BATCH) return { items, nextCursor: null };
      before = end.id;
    }
  };
}
