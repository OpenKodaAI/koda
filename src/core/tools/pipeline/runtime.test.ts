import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { Decision, DecisionInput } from '../../guardrails';
import { toolHarness, type ToolHarness } from '../testing/harness';

let t: MigratedTestDb;
let h: ToolHarness;
beforeEach(() => {
  t = migratedTestDb();
  h = toolHarness(t);
});
afterEach(() => t.close());

const decision: Decision = {
  decision: 'ask',
  effectiveMode: 'ask',
  reasonCodes: ['mode_ask'],
  taint: 'clean',
  ruleId: null,
  details: null,
};
const authority = { active: () => true, retry: () => null, scope: 'local' };
function request(): DecisionInput {
  return {
    runId: h.runId,
    sessionId: h.sessionId,
    agentId: h.agentId,
    stepId: t.ids.next('stp'),
    classes: ['execute'],
    toolName: 'Bash',
    argsDigest: 'd'.repeat(64),
    args: { command: 'synthetic-command' },
  };
}

it('L08 §4.1: CLI permission rows retain no arguments and close once on confirmed success', () => {
  const input = request();
  h.redactor.addSecret('sec_1', 'api', 'password', 'synthetic-command');
  const { call, approvalId } = h.pipeline.runtimePermission(
    authority,
    input,
    {
      ...decision,
      details: {
        rows: [{ labelKey: 'test.command', value: 'synthetic-command' }],
        global: false,
        external: false,
      },
    },
    'synthetic-call',
  );
  expect(approvalId).toBeTruthy();
  expect(JSON.stringify(h.approvals.raised)).not.toContain('synthetic-command');
  expect(h.row(call.stepId)).toMatchObject({
    args_json: '{}',
    args_digest: input.argsDigest,
    executor: 'runtime',
    status: 'awaiting_approval',
  });
  expect(JSON.stringify(h.row(call.stepId))).not.toContain('synthetic-call');
  expect(h.guard.decisions).toEqual([{ decision: 'ask', approvalId, stepId: call.stepId }]);
  expect(h.pipeline.runtimeStatus(call, 'done')).toBe(false);
  expect(h.pipeline.runtimeStatus(call, 'running')).toBe(false);
  expect(h.pipeline.runtimeStatus(call, 'denied', 'user_denied')).toBe(true);
  const allowed = h.pipeline.runtimePermission(
    authority,
    request(),
    { ...decision, decision: 'allow' },
    'safe-call',
  );
  expect(h.pipeline.runtimeStatus(allowed.call, 'running')).toBe(true);
  expect(h.pipeline.runtimeStatus(allowed.call, 'done')).toBe(true);
  expect(h.pipeline.runtimeStatus(allowed.call, 'failed')).toBe(false);
  expect(h.types()).toEqual([
    'tool.requested',
    'tool.decided',
    'tool.denied',
    'tool.requested',
    'tool.decided',
    'tool.started',
    'tool.finished',
  ]);
});

it('L08 AC 21: a lost remote effect is never replayable by Koda', () => {
  const input = { ...request(), toolName: 'delete', classes: ['delete' as const] };
  const { call } = h.pipeline.runtimePermission(
    authority,
    input,
    { ...decision, decision: 'allow' },
    'delete-1',
  );
  expect(h.pipeline.runtimeStatus(call, 'running')).toBe(true);
  expect(h.pipeline.runtimeStatus(call, 'cancelled')).toBe(true);
  expect(h.row(call.stepId)).toMatchObject({ status: 'unknown' });
  expect(h.approvals.raised[0]).toMatchObject({
    kind: 'outcome_unknown',
    options: ['happened', 'skip'],
  });
  expect(h.pipeline.runtimeStatus(call, 'cancelled')).toBe(false);
});

it('L09 AC 47: a changed execution context cannot spend a CLI grant', () => {
  const first = h.pipeline.runtimePermission(authority, request(), decision, 'a');
  expect(h.pipeline.runtimeStatus(first.call, 'denied')).toBe(true);
  const granted = { ...authority, retry: () => first.approvalId };
  const retry = h.pipeline.runtimePermission(
    { ...granted, scope: 'other' },
    request(),
    decision,
    'b',
  );
  expect(retry.approvalId).toBeTruthy();
  expect(retry.retry).toBeNull();
  expect(h.pipeline.runtimePermission(granted, request(), decision, 'c').retry).toBeNull();
  const allowed = h.pipeline.runtimePermission(
    { ...authority, retry: () => retry.approvalId, scope: 'other' },
    request(),
    decision,
    'd',
  );
  expect(allowed.retry).toBe(retry.approvalId);
  expect(allowed.approvalId).toBeNull();
  expect(h.guard.decisions.at(-1)).toMatchObject({
    decision: 'allow',
    approvalId: retry.approvalId,
  });
});

it('L09 AC 47: an old callback cannot spend a new grant after interruption', () => {
  const expired = h.pipeline.runtimePermission(authority, request(), decision, 'first');
  expect(h.pipeline.runtimeStatus(expired.call, 'denied', 'approval_expired')).toBe(true);
  let retries = 0;
  const retry = () => {
    retries++;
    return expired.approvalId;
  };
  const stale = { ...authority, active: () => false, retry };
  expect(() => h.pipeline.runtimePermission(stale, request(), decision, 'old')).toThrow();
  expect(retries).toBe(0);
  const repeated = h.pipeline.runtimePermission(
    { ...authority, retry },
    request(),
    decision,
    'new',
  );
  expect(repeated.retry).toBe(expired.approvalId);
  expect(retries).toBe(1);
  expect(
    h.pipeline.runtimePermission({ ...authority, retry }, request(), decision, 'again').retry,
  ).toBeNull();
});
