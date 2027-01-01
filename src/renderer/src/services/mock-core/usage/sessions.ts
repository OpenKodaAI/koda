import type { SessionStep, SessionUsageRow } from '@koda/contracts/entities/reports';
import type { RunView, StepView } from '@koda/contracts/entities/session';
import { fail } from '../kernel';
import type { ConversationLog, MockSessions } from '../simulator/sessions';
import type { MockState } from '../state';
import type { FixtureSession } from './fixture';
import { groupRows, tallyOf, tokensOf, usageOf, usd, type LedgerRow } from './rows';

/** Sessions and their steps for the reports (L21 §5.9.6, §5.9.8). */

export type SessionFact = Omit<FixtureSession, 'id' | 'agentId' | 'endedAt'> & {
  agentId: string | null;
  activeSeconds: number;
};

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const PLANS = new Set(['update_plan', 'TodoWrite']);
const EDITS = new Set(['write_file', 'edit_file', 'move_path', 'delete_path', 'Write', 'Edit']);

function kindOf(tools: readonly StepView[]): SessionStep['kind'] {
  if (tools.length === 0) return 'reply';
  const named = (names: ReadonlySet<string>) =>
    tools.some(({ toolName }) => toolName !== null && names.has(toolName));
  if (named(PLANS)) return 'plan';
  return named(EDITS) ? 'edit' : 'tool';
}

function stepsOf(runs: readonly RunView[], now: number): SessionFact['steps'] {
  return runs.flatMap((run) => {
    const { steps } = run;
    return steps.flatMap((step, index) => {
      if (step.kind !== 'model') return [];
      const rest = steps.slice(index + 1);
      const next = rest.findIndex((row) => row.kind === 'model');
      const tools = next < 0 ? rest : rest.slice(0, next);
      const last = tools.at(-1) ?? step;
      return {
        id: step.id as `stp_${string}`,
        kind: kindOf(tools),
        startedAt: Date.parse(step.createdAt),
        endedAt: last.endedAt === null ? now : Date.parse(last.endedAt),
      };
    });
  });
}

/** A log keeps the runs of every session of its conversation, also after `/clear`. */
function factOf(
  log: ConversationLog,
  id: string,
  state: MockState,
  now: number,
): SessionFact | undefined {
  const runs = log.runs.filter((run) => run.sessionId === id);
  const [first] = runs;
  const last = runs.at(-1);
  if (!first || !last) return undefined;
  const active = runs.some((run) => !TERMINAL.has(run.state));
  const seconds = runs.reduce((sum, run) => {
    if (!run.startedAt) return sum;
    return sum + (run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt);
  }, 0);
  return {
    title: state.conversations.get(log.conversationId)?.title ?? '',
    agentId: first.agentId,
    startedAt: Math.max(
      Date.parse(log.closed.find((row) => row.id === id)?.createdAt ?? log.createdAt),
      Date.parse(first.queuedAt),
    ),
    activeSeconds: Math.round(seconds / 1_000),
    status: active
      ? 'running'
      : last.state === 'failed'
        ? 'failed'
        : last.state === 'completed'
          ? 'completed'
          : 'stopped',
    steps: stepsOf(runs, now),
  };
}

/** What the engine of the mock knows about a session of the ledger. */
export function createFacts(
  state: MockState,
  sessions: MockSessions,
  fixture: () => readonly FixtureSession[],
) {
  return (id: string, now: number): SessionFact | undefined => {
    const row = fixture().find((session) => session.id === id);
    if (row)
      return {
        ...row,
        activeSeconds: Math.round(
          ((row.status === 'running' ? now : row.endedAt) - row.startedAt) / 1_000,
        ),
      };
    const log = sessions.all().find((one) => one.runs.some((run) => run.sessionId === id));
    return log && factOf(log, id, state, now);
  };
}
export type Facts = ReturnType<typeof createFacts>;

export interface SessionQuery {
  status?: SessionUsageRow['status'];
  query?: string;
  cursor?: string;
  limit?: number;
}

/** Newest first. The cursor is the last session of the page. */
export function sessionPage(
  ledger: readonly LedgerRow[],
  inRange: readonly LedgerRow[],
  { status, query, cursor, limit = 50 }: SessionQuery,
  facts: Facts,
  now: number,
): { items: SessionUsageRow[]; nextCursor: string | null } {
  const words = query?.trim().toLowerCase() ?? '';
  const calls = groupRows(ledger, (row) => row.sessionId);
  const all = [...new Set(inRange.flatMap((row) => row.sessionId ?? []))]
    .flatMap((id) => {
      const fact = facts(id, now);
      return fact ? { id, fact } : [];
    })
    .filter(({ fact }) => status === undefined || fact.status === status)
    .filter(({ fact }) => fact.title.toLowerCase().includes(words))
    .sort((a, b) => b.fact.startedAt - a.fact.startedAt || (a.id < b.id ? 1 : -1));
  let start = 0;
  if (cursor !== undefined) {
    const last = all.findIndex(({ id }) => btoa(id) === cursor);
    if (last < 0) fail('rpc.invalid_input', 'cursor');
    start = last + 1;
  }
  const page = all.slice(start, start + limit);
  const end = page.at(-1);
  return {
    items: page.map(({ id, fact }) => {
      // The sums of the whole session, also when it began before the range.
      const own = calls.get(id) ?? [];
      const tally = tallyOf(own);
      const models = [...groupRows(own, (row) => row.modelId)]
        .map(([model, rows]) => ({ model, tokens: rows.reduce((n, r) => n + tokensOf(r), 0) }))
        .sort((a, b) => b.tokens - a.tokens || (a.model < b.model ? -1 : 1));
      return {
        id,
        title: fact.title,
        agentId: fact.agentId as SessionUsageRow['agentId'],
        modelId: models[0]?.model ?? null,
        startedAt: new Date(fact.startedAt).toISOString(),
        durationSeconds: fact.activeSeconds,
        tokens: tally.tokens,
        billedUsd: usd(tally.billed),
        equivalentUsd: usd(tally.equivalent),
        status: fact.status,
      };
    }),
    nextCursor: end && start + limit < all.length ? btoa(end.id) : null,
  };
}

/** The steps and `overhead` add up to the session. */
export function sessionSteps(rows: readonly LedgerRow[], fact: SessionFact) {
  const known = new Set<string>(fact.steps.map((step) => step.id));
  const isStep = (row: LedgerRow) => row.stepId !== null && known.has(row.stepId);
  const last = fact.steps.length - 1;
  const steps: SessionStep[] = fact.steps.map((step, index) => ({
    ...usageOf(rows.filter((row) => row.stepId === step.id)),
    id: step.id,
    kind: step.kind,
    startedAt: new Date(step.startedAt).toISOString(),
    durationSeconds: Math.max(0, step.endedAt - step.startedAt) / 1_000,
    failed: index === last && fact.status === 'failed',
  }));
  for (const row of rows.filter((call) => call.purpose === 'compaction' && !isStep(call)))
    steps.push({
      ...usageOf([row]),
      id: row.id,
      kind: 'context',
      startedAt: new Date(row.at).toISOString(),
      durationSeconds: 1,
      failed: false,
    });
  steps.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  return {
    steps,
    overhead: usageOf(rows.filter((row) => row.purpose !== 'compaction' && !isStep(row))),
  };
}
