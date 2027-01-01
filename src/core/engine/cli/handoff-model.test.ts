import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { MODEL_B } from '../runs/testing';
import { cliScenario } from './session-fixture';
import { fixture } from './testing';

let h: ReturnType<typeof fixture>;
const { run, change, active } = cliScenario(
  () => fixture(migratedTestDb()),
  (state) => {
    h = state;
    h.state.acpAgent = h.agentId;
    h.caps.resume = false;
    h.caps.models = ['model-a', 'model-b'];
  },
);

it.each(['idle', 'busy'] as const)(
  'R3921: an incompatible ACP model receives a new session before replacing the %s process',
  async (when) => {
    if (when === 'busy') {
      const events = h.script.events;
      h.script.events = async function* (turn) {
        h.script.events = events;
        expect((await change()).value.handoff).toBe(false);
        yield* events(turn);
      };
    }
    const first = await run('retain this');
    const parent = active();
    expect(h.run(first)).toMatchObject({ runtime: 'acp', status: 'completed' });
    if (when === 'idle') {
      const switched = await change();
      expect(switched.value.handoff).toBe(true);
    }
    const next = await run('continue here');
    const current = active();
    expect(h.run(next)).toMatchObject({
      model_id: MODEL_B,
      runtime: 'acp',
      status: 'completed',
      hold_reason: null,
      error_code: null,
      session_id: current.id,
    });
    expect(current).toMatchObject({ seed: 'handoff', predecessor_session_id: parent.id });
    expect(h.starts).toHaveLength(2);
    expect(h.starts[1]).toMatchObject({
      sessionId: current.id,
      credentialId: h.starts[0]?.credentialId,
      model: { slug: 'model-b' },
    });
    expect(h.starts[1]?.resumeExternalId).toBeUndefined();
    expect(h.turns[1]?.message).toContain('<handoff_summary>');
    expect(h.turns[1]?.message).toContain('retain this');
    expect(h.turns[1]?.message).toContain('continue here');
    expect(h.held.size).toBe(1);
    expect(h.native).not.toHaveBeenCalled();
  },
);

it('R3921: two turns on the same nonresumable model share the live process', async () => {
  await run('one');
  const parent = active();
  expect(h.status(await run('two'))).toBe('completed');
  expect(active().id).toBe(parent.id);
  expect(h.starts).toHaveLength(1);
  expect(h.turns).toHaveLength(2);
  expect(h.turns[1]?.message).not.toContain('<handoff_summary>');
});

it('R3921: a resumable model change can reuse the external thread', async () => {
  h.caps.resume = true;
  await run('one');
  const parent = active();
  expect((await change()).value.handoff).toBe(false);
  expect(h.status(await run('two'))).toBe('completed');
  expect(active().id).toBe(parent.id);
  expect(h.starts).toHaveLength(2);
  expect(h.starts[1]).toMatchObject({ resumeExternalId: 'thread-100', model: { slug: 'model-b' } });
});
