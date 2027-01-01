import { KodaError, toIso, type Clock, type Logger } from '../kernel';
import type { DbObserver } from '../db';
import type { LoopDelay, SlowOperation } from './ports';

/** L27 §5.3: a statement on the Core thread, and a transaction that waits for the disk. */
export const STATEMENT_BUDGET_MS = 16;
export const DURABLE_BUDGET_MS = 60;
/** A call that waits for no person and no server, and still takes this long, is worth a line. */
export const SLOW_CALL_MS = 100;
/** A metric speaks at most once in this time (L27 §3). */
export const QUIET_MS = 600_000;
/** L27 §5.4: the 99th percentile of the delays of ten seconds. */
export const LOOP_BUDGET_MS = 50;
const LOOP_WINDOWS = 10;
const NAME_MAX = 200;

/** Text constants of SQL. One is part of the program, and one with a value in it is a defect. */
const LITERAL = /'(?:[^']|'')*'/g;

/** The words of a statement without anything between quotes (L27 §7). */
export function statementName(sql: string): string {
  return sql.replace(LITERAL, "'?'").replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) || 'sql';
}

export const round = (ms: number) => Math.round(Math.max(0, ms) * 100) / 100;

export interface GuardDeps {
  clock: Clock;
  logger: Logger;
  elapsed(): number;
  strict: boolean;
  slow(operation: SlowOperation): void;
  /** `perf.budget_exceeded`. It runs outside of every write transaction. */
  exceeded(event: { metric: string; valueMs: number; budgetMs: number }): void;
}

export function createGuard(deps: GuardDeps) {
  const { clock, logger } = deps;
  const spoke = new Map<string, number>();
  /** Of the sample that is being taken. */
  let writeMaxMs = 0;
  let statementsSlow = 0;

  const slow = (kind: SlowOperation['kind'], name: string, ms: number) =>
    deps.slow({ at: toIso(clock.now()), kind, name, ms: round(ms) });

  function exceeded(metric: string, valueMs: number, budgetMs: number, name: string): void {
    const now = clock.monotonic();
    const before = spoke.get(metric);
    if (before !== undefined && now - before < QUIET_MS) return;
    spoke.set(metric, now);
    logger.warn('perf budget exceeded', { metric, valueMs, budgetMs, name });
    deps.exceeded({ metric, valueMs, budgetMs });
  }

  function over(metric: string, name: string, ms: number, budgetMs: number, ok: boolean): void {
    statementsSlow += 1;
    slow('sql', name, ms);
    exceeded(metric, round(ms), budgetMs, name);
    // The error of the statement itself says more.
    if (deps.strict && ok)
      throw new KodaError('core.internal', { detail: `${metric}: ${round(ms)} ms: ${name}` });
  }

  const observer: DbObserver = {
    elapsed: deps.elapsed,
    statement(sql, ms, ok) {
      if (ms > STATEMENT_BUDGET_MS)
        over('db.statement', statementName(sql), ms, STATEMENT_BUDGET_MS, ok);
    },
    transaction(ms, durable) {
      if (ms > writeMaxMs) writeMaxMs = ms;
      if (durable && ms > DURABLE_BUDGET_MS)
        over('db.durable', 'durable transaction', ms, DURABLE_BUDGET_MS, true);
    },
  };

  let windows: LoopDelay[] = [];

  return {
    observer,
    slow,
    /** One second of the event loop. Undefined: nobody measured it, so the ten start again. */
    loop(delay: LoopDelay | undefined): void {
      windows = delay ? [...windows, delay].slice(-LOOP_WINDOWS) : [];
      if (windows.length < LOOP_WINDOWS) return;
      const count = windows.reduce((sum, one) => sum + one.count, 0);
      const worst = windows.flatMap((one) => one.worst).sort((a, b) => b - a);
      const p99 = worst[count - Math.ceil(count * 0.99)] ?? 0;
      if (p99 > LOOP_BUDGET_MS)
        exceeded('event-loop.p99', round(p99), LOOP_BUDGET_MS, 'event-loop');
    },
    call(procedure: string, ms: number): void {
      if (ms > SLOW_CALL_MS) slow('rpc', procedure, ms);
    },
    /** What the database did since the last call. */
    take() {
      const taken = { dbWriteMaxMs: round(writeMaxMs), dbStatementsSlow: statementsSlow };
      writeMaxMs = 0;
      statementsSlow = 0;
      return taken;
    },
  };
}
