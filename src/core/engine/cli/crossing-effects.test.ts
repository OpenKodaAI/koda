import { afterEach, beforeEach, expect, it } from 'vitest';
import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { insertCall, setCallStatus, toolDigest } from '../../tools';
import { requireRun } from '../runs/rows';
import { MODEL_A } from '../runs/testing';
import { crossingFixture, rejected } from '../../../../test/fixtures/m6-cli-crossing';

let h: ReturnType<typeof crossingFixture>;
beforeEach(() => {
  h = crossingFixture(migratedTestDb());
});
afterEach(async () => h.close());

function action(risk: string, status: 'ok' | 'denied' | 'error'): RuntimeEvent[] {
  const callId = 'one';
  return [
    { type: 'tool.requested', callId, tool: 'example', riskClasses: [risk], input: {} },
    { type: 'tool.started', callId },
    { type: 'tool.finished', callId, status, resultRef: null },
  ];
}
it.each([
  ['written', action('write', 'ok'), true],
  ['without consent', action('write', 'ok'), false],
  ['partial', action('execute', 'error'), true],
  ['sent', action('send', 'ok'), true],
  ['file notification', [{ type: 'file.changed', path: 'example', diffRef: null }], true],
] as [string, RuntimeEvent[], boolean][])(
  'L04 AC 26: no automatic handoff or timed replay after a CLI effect (%s)',
  async (_kind, events, allowCrossing) => {
    h.grant.allowCrossing = allowCrossing;
    const { row, hops, before, runId } = await h.tryTurn([...events, rejected(h.resetAt)]);
    expect(h.native).not.toHaveBeenCalled();
    expect(hops).toEqual([]);
    expect(h.deps.oneShot).not.toHaveBeenCalled();
    expect(row).toMatchObject({
      status: 'failed',
      error_code: 'run.interrupted',
      session_id: before,
      model_id: MODEL_A,
    });
    expect(h.ports.routing!.limit).toHaveBeenCalledWith(
      expect.anything(),
      'provider.usage_limit',
      h.resetAt,
    );
    h.clock.advance(120_000);
    h.core.scheduler.pass();
    expect(h.status(runId)).toBe('failed');
    expect(h.turns).toHaveLength(1);
    expect(
      h.db.conn
        .prepare("select error_code from steps where run_id=? and kind='model'")
        .pluck()
        .all(runId),
    ).toEqual(['provider.usage_limit']);
    expect(
      h.db.conn.prepare('select error_code from usage_events where run_id=?').pluck().all(runId),
    ).toEqual(['provider.usage_limit']);
    expect(
      h.db.conn.prepare('select count(*) from tool_calls where run_id=?').pluck().get(runId),
    ).toBe(events.length === 1 ? 0 : 1);
    expect(
      h.db.conn
        .prepare("select text from messages where run_id=? and author_kind='agent'")
        .pluck()
        .get(runId),
    ).toBe('unfinished');
  },
);

it.each([action('read', 'ok'), action('execute', 'denied')].map((events) => ({ events })))(
  'L04 AC 26: a harmless or denied tool still permits an authorized fallback',
  async ({ events }) => {
    h.grant.allowCrossing = true;
    const { row } = await h.tryTurn([...events, rejected(h.resetAt)]);
    expect(row.status).toBe('completed');
    expect(h.native).toHaveBeenCalledOnce();
  },
);

it('L04 AC 26: a pending CLI outcome keeps its confirmation instead of falling through to the network', async () => {
  h.grant.allowCrossing = true;
  const raise = h.deps.toolApprovals.raise;
  h.deps.toolApprovals.raise = (input, tx) => {
    if (input.runId) h.core.transitions.apply(input.runId, 'unknown_raised', 'system', {}, tx);
    return raise(input, tx);
  };
  const { row, hops } = await h.tryTurn([...action('send', 'ok').slice(0, 2), rejected(h.resetAt)]);
  expect(row.status).toBe('waiting_approval');
  expect(hops).toEqual([]);
  expect(raise).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: 'outcome_unknown', options: ['happened', 'skip'] }),
    expect.anything(),
  );
  expect(h.db.conn.prepare('select status from tool_calls').pluck().all()).toEqual(['unknown']);
  expect(h.native).not.toHaveBeenCalled();
  expect(h.deps.role.resolveRole).not.toHaveBeenCalled();
});

function mediatedWrite(runId: string) {
  const stepId = h.ids.next('stp');
  const sessionId = requireRun(h.db, runId).session_id;
  const log = h.driver.toolLog;
  const now = h.clock.now();
  h.db.write((tx) => {
    insertCall(log, tx, {
      request: {
        stepId,
        runId,
        sessionId,
        agentId: h.agentId,
        toolName: 'write',
        providerCallId: 'mediated',
        args: {},
      },
      classes: ['write'],
      argsJson: '{}',
      argsDigest: toolDigest('{}'),
      unknownClass: false,
      target: null,
      viewKind: 'tool',
      now,
    });
    setCallStatus(log, tx, stepId, 'running', now);
    setCallStatus(log, tx, stepId, 'done', now);
  });
}

it.each([true, false])(
  'L04 AC 26: only writes in the failed CLI step block a hop (earlier=%s)',
  async (earlier) => {
    h.grant.allowCrossing = true;
    const { runId } = h.send(h.conversationId, 'request');
    if (earlier) mediatedWrite(runId);
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      if (!earlier) mediatedWrite(runId);
      yield rejected(h.resetAt);
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'error' };
    };
    await h.driver.start(runId);
    expect(h.status(runId)).toBe(earlier ? 'completed' : 'failed');
    expect(h.native).toHaveBeenCalledTimes(earlier ? 1 : 0);
    expect(
      h.db.conn.prepare('select status from tool_calls where run_id=?').pluck().all(runId),
    ).toEqual(['done']);
  },
);

it('L04 AC 26: a completed write still invalidates a signed-out login without switching account', async () => {
  h.grant.allowCrossing = true;
  const { row, hops } = await h.tryTurn([
    ...action('write', 'ok'),
    { type: 'runtime.error', error: new KodaError('provider.cli_signed_out').toJSON() },
  ]);
  expect(row).toMatchObject({ status: 'failed', error_code: 'run.interrupted' });
  expect(hops).toEqual([]);
  expect(h.ports.routing!.rejectCredential).toHaveBeenCalledExactlyOnceWith(h.credentialId);
  expect(h.native).not.toHaveBeenCalled();
});
