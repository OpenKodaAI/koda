import { expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { MODEL_A, MODEL_B, PRV_A } from '../runs/testing';
import { fixture } from './testing';
import { triggerSession } from '../sessions/trigger';
import { cliScenario } from './session-fixture';

let h: ReturnType<typeof fixture>;
const { active } = cliScenario(
  () => fixture(migratedTestDb()),
  (state) => {
    h = state;
  },
);

it('L05 §5.1: a fallback cannot change the pinned credential within the same CLI runtime', async () => {
  const { runId } = h.send(h.conversationId, 'one');
  const routing = h.ports.routing!;
  const other = h.ids.next('crd');
  routing.select = ({ modelId }) => ({
    modelId,
    credentialId: modelId === MODEL_A ? h.credentialId : other,
    connectionId: PRV_A,
    runtime: 'codex',
    effort: null,
    cooldownUntil: modelId === MODEL_A ? 100000 : null,
  });
  routing.fallbacks = () => [{ modelId: MODEL_B, allowCrossing: true }];
  await h.driver.start(runId);
  expect(h.run(runId)).toMatchObject({
    status: 'held',
    hold_reason: 'usage-limit',
    model_id: MODEL_A,
  });
  expect(h.starts).toEqual([]);
  expect(h.native).not.toHaveBeenCalled();
});

it('R2311: the user trigger of a queued directive can span two handoffs, but never a cutoff', async () => {
  h.state.kind = 'native';
  const first = h.send(h.conversationId, 'original');
  const second = h.send(h.conversationId, '/remember next');
  const source = active().id;
  const messageId = String(h.run(second.runId).input_message_id);
  const routing = h.ports.routing!;
  routing.select = ({ modelId }) => ({
    modelId,
    credentialId: h.credentialId,
    connectionId: PRV_A,
    runtime: modelId === MODEL_A ? 'native' : 'codex',
    effort: null,
    cooldownUntil: modelId === MODEL_A ? 100000 : null,
  });
  routing.fallbacks = () => [{ modelId: MODEL_B, allowCrossing: true }];
  h.ports.tools.runStep = vi.fn(async () => [
    { status: 'done' as const, modelResult: 'saved', errorCode: null },
  ]);
  h.state.kind = 'codex';
  await h.driver.start(first.runId);
  expect(h.status(first.runId)).toBe('completed');
  const middle = active().id;
  expect(triggerSession(h.db, middle, messageId)).toBe(source);
  h.core.scheduler.pass();
  await h.driver.start(second.runId);
  expect(h.status(second.runId)).toBe('completed');
  expect(h.ports.tools.runStep).toHaveBeenCalledWith(
    [expect.objectContaining({ runId: second.runId, toolName: 'remember' })],
    expect.anything(),
  );
  expect(active().id).not.toBe(middle);
  expect(triggerSession(h.db, active().id, messageId)).toBe(source);
  h.db.conn.prepare('update sessions set parent_seq=0 where id=?').run(middle);
  expect(triggerSession(h.db, active().id, messageId)).toBeUndefined();
});

it('R3084: a trigger cannot cross a conversation, rewind or deletion', async () => {
  const sent = h.send(h.conversationId, 'scoped');
  await h.driver.start(sent.runId);
  const trigger = String(h.run(sent.runId).input_message_id);
  const origin = active().id;
  expect(triggerSession(h.db, origin, trigger)).toBe(origin);
  const other = h.send(h.extraConversation(h.agentId), 'elsewhere');
  await h.driver.start(other.runId);
  const unrelated = String(h.run(other.runId).session_id);
  h.db.conn
    .prepare(
      "update sessions set seed='handoff',predecessor_session_id=?,parent_seq=999 where id=?",
    )
    .run(unrelated, origin);
  h.db.conn.prepare("update sessions set status='closed' where id=?").run(unrelated);
  expect(triggerSession(h.db, origin, String(h.run(other.runId).input_message_id))).toBeUndefined();
  h.db.conn.prepare("update messages set branch='rewound' where id=?").run(trigger);
  expect(triggerSession(h.db, origin, trigger)).toBeUndefined();
  h.db.conn
    .prepare("update messages set branch='current',status='deleted' where id=?")
    .run(trigger);
  expect(triggerSession(h.db, origin, trigger)).toBeUndefined();
});

it('L05 §5.4: losing the active login retries a consented fallback with its own credential', async () => {
  const original = h.script.events;
  h.script.events = async function* (turn) {
    yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
    yield { type: 'runtime.error', error: new KodaError('provider.cli_signed_out').toJSON() };
    h.script.events = original;
    yield { type: 'turn.completed', turnId: turn.turnId, stopReason: 'error' };
  };
  const routing = h.ports.routing!;
  routing.rejectCredential = vi.fn(() => {
    h.state.acpAgent = h.agentId;
  });
  routing.fallbacks = () => [{ modelId: MODEL_B, allowCrossing: true }];
  const { runId } = h.send(h.conversationId, 'fallback');
  const prior = active().id;
  await h.driver.start(runId);
  expect(routing.rejectCredential).toHaveBeenCalledWith(h.credentialId);
  expect(h.run(runId)).toMatchObject({
    status: 'completed',
    runtime: 'acp',
    model_id: MODEL_B,
    session_id: active().id,
  });
  expect(active().predecessor_session_id).toBe(prior);
  expect(h.starts[0]?.credentialId).not.toBe(h.starts[1]?.credentialId);
  expect(h.starts[1]?.resumeExternalId).toBeUndefined();
  expect(h.native).not.toHaveBeenCalled();
});
