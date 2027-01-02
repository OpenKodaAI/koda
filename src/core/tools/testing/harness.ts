import type { SettingsRepository } from '../../db';
import { createEventStore, createSettingsRepository } from '../../db';
import { recordingFaults, type FaultPoint } from '../../kernel/faults';
import { seededRandom } from '../../kernel';
import { createRedactor } from '../../secrets';
import { createToolPipeline, type Pipeline } from '../pipeline/pipeline';
import { createRegistry, type Registry } from '../registry/registry';
import type { AnyToolSpec } from '../registry/spec';
import { createResultStore } from '../result-store/result-store';
import { fakeApprovals, fakeBlobs, fakeCovered, fakeGuardrails, fakeTaint } from './ports';
import { fakeSessionLog, seedRun, type TestDb } from './run';
import { fakeScopes, scriptedSpawner, type ScriptedChild } from './spawner';
import type { Decision, DecisionInput } from '../../guardrails';
import type { DynamicToolSource, ToolArgsSealer, ToolCallRequest } from '../ports';

/**
 * Test-only (imported by `*.test.ts` alone): the registry and the pipeline wired to the fakes of
 * `run.ts`, `ports.ts` and `spawner.ts` on a migrated temp database.
 */

export interface HarnessOptions {
  dynamic?: DynamicToolSource;
  specs?: readonly AnyToolSpec[];
  decide?: (input: DecisionInput) => Partial<Decision>;
  faults?: readonly FaultPoint[];
  script?: (child: ScriptedChild) => void;
  /** M's sealing of replayable args; absent: kept in memory (no vault). */
  sealer?: ToolArgsSealer;
  /** How long the run has waited for the person. */
  waitedMs?: () => number;
}

export function toolHarness(t: TestDb, options: HarnessOptions = {}) {
  const seeded = seedRun(t);
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  const settings: SettingsRepository = createSettingsRepository({
    db: t.db,
    feed: t.feed,
    clock: t.clock,
  });
  const covered = fakeCovered();
  const registry: Registry = createRegistry({
    db: t.db,
    clock: t.clock,
    events,
    settings,
    covered: covered.covered,
    ...(options.dynamic ? { dynamic: options.dynamic } : {}),
  });
  for (const spec of options.specs ?? []) registry.register(spec);
  registry.sync();
  const session = fakeSessionLog(t);
  const guard = fakeGuardrails(options.decide);
  const approvals = fakeApprovals(t.ids);
  const taint = fakeTaint();
  const blobs = fakeBlobs(t);
  const spawn = scriptedSpawner(options.script);
  const scopes = fakeScopes(t, spawn.spawner);
  const kill = { engaged: false };
  const faults = recordingFaults(options.faults ?? []);
  const redactor = createRedactor();
  const results = createResultStore({ db: t.db, blobs: blobs.blobs });
  const pipeline: Pipeline = createToolPipeline({
    ids: t.ids,
    db: t.db,
    clock: t.clock,
    random: seededRandom(7),
    faults,
    registry,
    ...(options.dynamic ? { dynamic: options.dynamic } : {}),
    log: session.log,
    guardrails: guard.guardrails,
    approvals: approvals.approvals,
    taint: taint.taint,
    killSwitch: { isEngaged: () => kill.engaged },
    scopes: scopes.scopes,
    results,
    redactor,
    sealer: options.sealer,
    ...(options.waitedMs
      ? { limits: { beforeToolCall: () => ({ kind: 'ok' }), waitedMs: options.waitedMs } }
      : {}),
  });
  let n = 0;
  const call = (toolName: string, args: unknown): ToolCallRequest => ({
    runId: seeded.runId,
    stepId: t.ids.next('stp'),
    sessionId: seeded.sessionId,
    agentId: seeded.agentId,
    toolName,
    providerCallId: `call_${(n += 1)}`,
    args,
  });
  const row = (stepId: string) =>
    t.db.conn.prepare('select * from tool_calls where step_id = ?').get(stepId) as
      Record<string, unknown> | undefined;
  return {
    ...seeded,
    t,
    events,
    settings,
    covered,
    registry,
    session,
    guard,
    approvals,
    taint,
    blobs,
    spawn,
    scopes,
    kill,
    faults,
    redactor,
    results,
    pipeline,
    call,
    row,
    types: () => session.events(seeded.sessionId).map((e) => e.type),
  };
}

export type ToolHarness = ReturnType<typeof toolHarness>;
