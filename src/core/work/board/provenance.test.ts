import { expect, it } from 'vitest';
import { systemWriter } from './context';
import type { RunFacts, Writer } from './ports';
import { OWNER, provenanceAfter, type Provenance } from './provenance';

const run = (facts: Partial<RunFacts> = {}): Writer => ({
  principal: 'agent:agt_01JF0000000000000000000000',
  actor: { kind: 'agent', agentId: 'agt_01JF0000000000000000000000' },
  run: {
    runId: 'run_1',
    rootRunId: 'run_0',
    agentId: 'agt_01JF0000000000000000000000',
    chainDepth: 1,
    mode: 'auto-edit',
    tainted: false,
    routesTaskId: null,
    ...facts,
  },
});
const user: Writer = { principal: 'device:dev_1', actor: { kind: 'user' } };
const write = { kind: 'instruction', taskId: 'tsk_1', onlyAssignee: false } as const;
const deep: Provenance = {
  origin_source: 'agent',
  origin_run_id: 'run_9',
  origin_root_run_id: 'run_8',
  origin_tainted: 1,
  origin_mode_cap: 'ask',
  chain_depth: 3,
};

it('L17 §5.13: a person changes nothing and starts clean', () => {
  expect(provenanceAfter(null, user, write)).toEqual(OWNER);
  expect(provenanceAfter(deep, user, write)).toEqual(deep);
  expect(provenanceAfter(deep, user, { kind: 'text' })).toEqual(deep);
});

it('L17 §5.13: an agent never clears taint, widens the cap or lowers the depth', () => {
  expect(provenanceAfter(null, run({ tainted: true }), write)).toEqual({
    origin_source: 'agent',
    origin_run_id: 'run_1',
    origin_root_run_id: 'run_0',
    origin_tainted: 1,
    origin_mode_cap: 'auto-edit',
    chain_depth: 2,
  });
  expect(provenanceAfter(deep, run({ mode: 'full-access', chainDepth: 0 }), write)).toEqual({
    ...deep,
    origin_run_id: 'run_1',
    origin_root_run_id: 'run_0',
  });
});

it('L17 §5.13: words beside the instruction only carry taint', () => {
  expect(provenanceAfter(OWNER, run({ tainted: true }), { kind: 'text' })).toEqual({
    ...OWNER,
    origin_tainted: 1,
  });
  expect(provenanceAfter(OWNER, run(), { kind: 'text' })).toEqual(OWNER);
});

it('L17 §5.13: the lead leaves no mark when it only names the agent of the task it routes', () => {
  const lead = run({ routesTaskId: 'tsk_1', tainted: true });
  expect(provenanceAfter(OWNER, lead, { ...write, onlyAssignee: true })).toEqual(OWNER);
  expect(provenanceAfter(OWNER, lead, write).origin_source).toBe('agent');
  expect(
    provenanceAfter(OWNER, lead, { ...write, taskId: 'tsk_2', onlyAssignee: true }).origin_source,
  ).toBe('agent');
  expect(provenanceAfter(null, lead, { ...write, taskId: null }).origin_source).toBe('agent');
});

it('L17 §5.13: an import is tainted and capped, and a sync keeps what an agent left', () => {
  const imported = { ...OWNER, origin_tainted: 1, origin_mode_cap: 'auto-edit' as const };
  expect(provenanceAfter(null, systemWriter(), { kind: 'import' })).toEqual(imported);
  expect(provenanceAfter(deep, systemWriter(), { kind: 'sync' })).toEqual(deep);
});
