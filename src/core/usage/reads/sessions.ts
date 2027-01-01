import * as z from 'zod';
import type { ReadDefinition } from '../../db';
import {
  RAW_SUMS,
  SpanSchema,
  UsageFilterSchema,
  adder,
  matching,
  type Sums,
  type Tally,
} from './tally.ts';

/** The reads of `reports.sessions` and `reports.sessionSteps` (L21 §5.9.6, §5.9.8). */

export interface SessionTotals {
  id: string;
  /** The whole session, also what it used outside the span. */
  tally: Tally;
  /** The model with the most tokens. */
  modelId: string | null;
}

const pageInput = z.object({
  span: SpanSchema,
  filter: UsageFilterSchema,
  /** The id of the last session of the page before. */
  before: z.string().max(64).nullable(),
  limit: z.int().min(1).max(100),
});

/**
 * Sessions with a call in the span, newest first. An id starts with the time it was made, so its
 * order is the order in which sessions began. The index gives one id after the other, and the read
 * stops at the limit.
 */
export const sessionsRead: ReadDefinition<z.infer<typeof pageInput>, SessionTotals[]> = {
  name: 'usage.sessions',
  input: pageInput,
  run({ conn, check }, { span, filter, before, limit }) {
    const { where, values } = matching(span, filter, 'raw');
    const next = conn
      .prepare('select max(session_id) from usage_events where session_id < ?')
      .pluck();
    const matches = conn
      .prepare(`select exists (select 1 from usage_events where session_id = @id and ${where})`)
      .pluck();
    const sums = conn.prepare(
      `select model_id as model, ${RAW_SUMS} from usage_events
        where session_id = ? group by model_id, source`,
    );
    const page: SessionTotals[] = [];
    let id: unknown = before ?? '~';
    while (page.length < limit) {
      check();
      id = next.get(id);
      if (typeof id !== 'string') break;
      if (matches.get({ ...values, id }) !== 1) continue;
      const total = adder();
      const models = new Map<string, number>();
      for (const row of sums.iterate(id) as IterableIterator<Sums & { model: string }>) {
        total.add(row);
        models.set(row.model, (models.get(row.model) ?? 0) + row.tokens);
      }
      const [top] = [...models].sort(([a, tokens], [b, more]) => more - tokens || (a < b ? -1 : 1));
      page.push({ id, tally: total.tally(), modelId: top?.[0] ?? null });
    }
    return page;
  },
};

export interface SessionLedger {
  /** By step and source. A null step is a call outside every step. */
  calls: (Sums & { step: string | null })[];
  compactions: (Sums & { id: string; startedAt: number; endedAt: number })[];
}

const ledgerInput = z.object({ sessionId: z.string().max(64) });

export const sessionLedgerRead: ReadDefinition<z.infer<typeof ledgerInput>, SessionLedger> = {
  name: 'usage.sessionLedger',
  input: ledgerInput,
  run: ({ conn }, { sessionId }) => ({
    calls: conn
      .prepare(
        `select step_id as step, ${RAW_SUMS} from usage_events
          where session_id = ? and purpose <> 'compaction' group by step_id, source`,
      )
      .all(sessionId) as SessionLedger['calls'],
    compactions: conn
      .prepare(
        `select id, started_at as startedAt, at as endedAt, ${RAW_SUMS} from usage_events
          where session_id = ? and purpose = 'compaction' group by id order by started_at, id`,
      )
      .all(sessionId) as SessionLedger['compactions'],
  }),
};

export const COST_COLUMNS = {
  rootRunId: 'root_run_id',
  automationRunId: 'automation_run_id',
  taskId: 'task_id',
  sessionId: 'session_id',
} as const;

const costInput = z.object({
  subject: z.enum(['rootRunId', 'automationRunId', 'taskId', 'sessionId']),
  id: z.string().max(64),
});

/** Every call of one piece of work (`usage.costOf`). */
export const costRead: ReadDefinition<z.infer<typeof costInput>, Tally> = {
  name: 'usage.cost',
  input: costInput,
  run({ conn }, { subject, id }) {
    const total = adder();
    const rows = conn.prepare(
      `select ${RAW_SUMS} from usage_events where ${COST_COLUMNS[subject]} = ? group by source`,
    );
    for (const row of rows.iterate(id) as IterableIterator<Sums>) total.add(row);
    return total.tally();
  },
};
