import type { SESSION_STEP_KINDS, SessionStep } from '@koda/contracts/entities/reports';
import { idSchema } from '@koda/contracts/schemas/ids';
import { toIso } from '../../kernel';
import type { SessionLedger } from '../reads/sessions';
import { adder, type Sums } from '../reads/tally';
import type { StepFact } from '../report-ports';
import { usageOf } from './views';

/** What a session did and what each part used (L21 §5.9.8, R4098). */

const MOST_STEPS = 10_000;

const RUNNERS = new Set([
  'vitest',
  'jest',
  'mocha',
  'ava',
  'pytest',
  'tox',
  'rspec',
  'phpunit',
  'ctest',
  'playwright',
  'cypress',
]);
/** `<program> test`. */
const PROGRAMS = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'go',
  'cargo',
  'swift',
  'dotnet',
  'mvn',
  'gradle',
  'make',
  'mix',
  'flutter',
  'dart',
  'rails',
]);
/** `<launcher> <runner>`. */
const LAUNCHERS = new Set(['npx', 'pnpm', 'yarn', 'bunx', 'bun', 'npm']);

function runsTests([first, second = '']: readonly [string, string?]): boolean {
  const program = (first.split(/[\\/]/).at(-1) ?? '').replace(/w?(\.(exe|cmd|bat))?$/, '');
  if (RUNNERS.has(program)) return true;
  if (PROGRAMS.has(program) && /^(test|t$|test:)/.test(second)) return true;
  return LAUNCHERS.has(program) && RUNNERS.has(second);
}

/** Koda's own tools, then those that a runtime names in its calls. */
const PLANS = new Set(['update_plan', 'TodoWrite']);
const EDITS = new Set([
  'write_file',
  'edit_file',
  'move_path',
  'delete_path',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'fileChange',
  'edit',
  'delete',
  'move',
]);

function kindOf({ tools }: StepFact): (typeof SESSION_STEP_KINDS)[number] {
  if (tools.length === 0) return 'reply';
  if (tools.some((tool) => PLANS.has(tool.name))) return 'plan';
  if (tools.some((tool) => tool.command && runsTests(tool.command))) return 'test';
  return tools.some((tool) => EDITS.has(tool.name)) ? 'edit' : 'tool';
}

const seconds = (from: number, to: number) => Math.max(0, to - from) / 1_000;

function tallyOf(rows: readonly Sums[] = []) {
  const sum = adder();
  for (const row of rows) sum.add(row);
  return usageOf(sum.tally());
}

/** The usage of the steps and `overhead` add up to the usage of the session. */
export function sessionSteps(facts: readonly StepFact[], ledger: SessionLedger, now: number) {
  const known = new Set(facts.map(({ id }) => id));
  // A call whose step the engine no longer has still belongs to the session.
  const calls = new Map<string | null, Sums[]>();
  for (const { step, ...sums } of ledger.calls) {
    const owner = step !== null && known.has(step) ? step : null;
    calls.set(owner, [...(calls.get(owner) ?? []), sums]);
  }
  const steps = facts.map((fact): { at: number; view: SessionStep } => ({
    at: fact.startedAt,
    view: {
      ...tallyOf(calls.get(fact.id)),
      id: idSchema('stp').parse(fact.id),
      kind: kindOf(fact),
      startedAt: toIso(fact.startedAt),
      durationSeconds: seconds(fact.startedAt, fact.endedAt ?? now),
      failed: fact.failed,
    },
  }));
  for (const row of ledger.compactions) {
    const next = steps.findIndex(({ at }) => at > row.startedAt);
    steps.splice(next < 0 ? steps.length : next, 0, {
      at: row.startedAt,
      view: {
        ...tallyOf([row]),
        id: idSchema('use').parse(row.id),
        kind: 'context',
        startedAt: toIso(row.startedAt),
        durationSeconds: seconds(row.startedAt, row.endedAt),
        failed: false,
      },
    });
  }
  return {
    steps: steps.slice(-MOST_STEPS).map(({ view }) => view),
    overhead: tallyOf(calls.get(null)),
  };
}
