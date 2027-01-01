import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { cliScenario } from './session-fixture';
import { fixture } from './testing';

let h: ReturnType<typeof fixture>;
const { run, active } = cliScenario(
  () => fixture(migratedTestDb()),
  (state) => {
    h = state;
    h.state.acpAgent = h.agentId;
    h.caps.resume = false;
  },
);

/** Each setting is fixed when a process starts, so a change retires it. */
const changes = {
  mode: () => {
    h.state.cap = 'plan';
  },
  effort: () => {
    const routing = h.ports.routing;
    if (!routing) throw new Error('Missing routing');
    const { select } = routing;
    routing.select = (...args) => {
      const model = select(...args);
      return model && { ...model, effort: 'high' };
    };
  },
  instructions: () => {
    const { agents } = h.deps.context;
    const forAgent = agents.forAgent.bind(agents);
    agents.forAgent = (id) => {
      const agent = forAgent(id);
      return agent && { ...agent, instructions: 'Write briefly.' };
    };
  },
  installation: () => {
    h.state.revision = 'v2';
  },
};

it.each(Object.keys(changes) as (keyof typeof changes)[])(
  'L05 §6 R4061: a changed %s transfers the history of a live process that cannot resume',
  async (change) => {
    await run('retain this');
    const parent = active();
    changes[change]();
    const next = await run('continue here');
    expect(h.run(next)).toMatchObject({ status: 'completed', hold_reason: null, error_code: null });
    expect(active()).toMatchObject({ seed: 'handoff', predecessor_session_id: parent.id });
    expect(h.starts).toHaveLength(2);
    expect(h.starts[1]?.resumeExternalId).toBeUndefined();
    expect(h.turns[1]?.message).toContain('<handoff_summary>');
    expect(h.turns[1]?.message).toContain('retain this');
    expect(h.held.size).toBe(1);
  },
);

it.each(['mode', 'effort', 'instructions'] as const)(
  'L05 §6 R4061: a changed %s resumes the external thread of a runtime that supports it',
  async (change) => {
    h.caps.resume = true;
    await run('one');
    const parent = active();
    changes[change]();
    expect(h.status(await run('two'))).toBe('completed');
    expect(active().id).toBe(parent.id);
    expect(h.starts[1]).toMatchObject({ resumeExternalId: 'thread-100' });
  },
);

it('L05 §6 R4061: instructions that change after the boundary transfer at the next dispatch', async () => {
  await run('retain this');
  const parent = active();
  const { limits } = h.ports;
  const { step } = limits;
  limits.step = (id) => {
    limits.step = step;
    changes.instructions();
    return step(id);
  };
  const next = await run('continue here');
  expect(h.run(next)).toMatchObject({ status: 'held', hold_reason: 'runtime-unavailable' });
  h.core.scheduler.pass();
  await h.driver.start(next);
  expect(h.run(next)).toMatchObject({ status: 'completed', hold_reason: null, error_code: null });
  expect(active()).toMatchObject({ seed: 'handoff', predecessor_session_id: parent.id });
  expect(h.turns[1]?.message).toContain('retain this');
});
