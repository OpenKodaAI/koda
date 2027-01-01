import { expect, it } from 'vitest';
import { cloud, crossingFixture, rejected } from '../../../../test/fixtures/m6-cli-crossing';
import { migratedTestDb } from '../../db/testing';
import { cliScenario } from './session-fixture';
import { fixture } from './testing';

/** The Core of a host: the desktop follows each session by its name (L05 §5.14.3, R5109). */

type Fixture = ReturnType<typeof fixture>;
let h: Fixture;
const { session, run, active } = cliScenario(
  () => fixture(migratedTestDb()),
  (state) => {
    h = state;
    h.deps.followed = true;
  },
);
const textOf = (n: number) => JSON.stringify(h.turns[n]);

it('R5109: a run that moves to a CLI stays in its session, and the CLI is told what was said', async () => {
  h.state.kind = 'native';
  const { runId } = h.send(h.conversationId, 'the word is marmalade');
  h.core.transitions.apply(runId, 'final', 'system');
  const before = active().id;
  h.state.kind = 'codex';
  await run('say it');
  expect(active().id).toBe(before);
  expect(h.turns).toHaveLength(1);
  expect(textOf(0)).toContain('the word is marmalade');
  expect(h.deps.oneShot).not.toHaveBeenCalled();
  // The thread goes on. It has heard all that and is not told again.
  await run('once more');
  expect(h.starts).toHaveLength(1);
  expect(textOf(1)).not.toContain('marmalade');
});

it('R5109: a thread that cannot be resumed is forgotten, and its session goes on', async () => {
  h.caps.resume = false;
  await run('the word is marmalade');
  const before = active().id;
  h.exit([...h.held.keys()][0]!);
  await expect.poll(session).toMatchObject({ state: 'idle', resumable: 0 });
  const next = await run('say it');
  expect(h.run(next)).toMatchObject({ status: 'completed', session_id: before });
  expect(h.starts).toHaveLength(2);
  expect(h.starts[1]?.resumeExternalId).toBeUndefined();
  expect(textOf(1)).toContain('the word is marmalade');
});

it('R5109: a fallback to another runtime stays in the session', async () => {
  const c = crossingFixture(migratedTestDb());
  try {
    c.deps.followed = true;
    c.grant.allowCrossing = true;
    const { row, before } = await c.tryTurn([rejected(c.resetAt)], false);
    expect(row).toMatchObject({
      ...{ status: 'completed', runtime: 'native', model_id: cloud, session_id: before },
    });
  } finally {
    await c.close();
  }
});
