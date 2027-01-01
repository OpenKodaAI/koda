import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sealLiveWork, sealTriggers } from '../../storage';
import { turn } from './m4-fixture';
import { call } from './m4-proposal-fixture';
import { says } from './m7-channels-fixture';
import { HELD, taskDesktop } from './m7-task-fixture';

/** Tasks whose run was live in a backup, after that backup was restored (L17 §4.3, L02 §4.4). */

const desktop = taskDesktop(() => startFakeProviderServer([...defaultRoutes]));
type Desktop = Awaited<ReturnType<typeof desktop>>;

/** Seals the database as a restore does and starts the Core on it. */
async function restored(d: Desktop) {
  const has = (table: string) =>
    d.t.db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table) !==
    undefined;
  const now = d.t.clock.now();
  d.t.db.transaction(() => {
    sealLiveWork(d.t.db, has, now);
    sealTriggers(d.t.db, has, { source: 'restore', now });
  })();
  await d.t.restart(true);
  await d.settled();
}

it('L17 §4.3: the run of a backup ends for its task at a restore, and the next one is linked', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  await d.t.load([{ ...says('Chart the reef', 'x'), delayMs: HELD }]);
  const task = await d.task('Chart the reef', { assigneeAgentId: ada as `agt_${string}` });
  await d.until(() => d.runsOf(task.id)[0]?.status === 'running');
  await restored(d);
  expect(d.runsOf(task.id)).toMatchObject([{ status: 'cancelled' }]);
  expect(d.linked(task.id)).toMatchObject([{ outcome: 'stopped' }]);

  await d.t.load([says('Chart the reef', 'Charted.')]);
  await d.start(task.id);
  await d.until(() => d.runsOf(task.id)[1]?.status === 'completed');
  await d.settled();
  const second = d.runsOf(task.id)[1];
  expect(d.linked(task.id)[1]).toMatchObject({ run_id: second?.id, outcome: 'finished' });
  expect(await d.get(task.id)).toMatchObject({
    status: 'in-review',
    development: { run: { state: 'finished' } },
  });
});

it('R4739: a comment that waited in the backup starts nobody after a restore, and is kept', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  const ben = await d.agent('Ben');
  await d.t.load([{ ...says('Chart the reef', 'x'), delayMs: HELD }]);
  const task = await d.task('Chart the reef', { assigneeAgentId: ada as `agt_${string}` });
  await d.until(() => d.runsOf(task.id)[0]?.status === 'running');
  // An agent gives the task to another one while its own run goes on (§4.3).
  d.t.db.prepare('update tasks set assignee_agent_id = ? where id = ?').run(ben, task.id);
  await d.comment(task.id, 'Also the north side.');
  // The start opens the vault too, which is when a waiting comment gets its next try.
  await restored(d);
  expect(d.runsOf(task.id)).toMatchObject([{ status: 'cancelled' }]);

  await d.t.load([says('Also the north side.', 'Charted.')]);
  await d.start(task.id);
  await d.until(() => d.runsOf(task.id)[1]?.status === 'completed');
});

it('L17 §5.4: a task that waited for an answer in the backup does not wait after the restore', async () => {
  const d = await desktop();
  const ada = await d.agent('Ada');
  const fields = [{ id: 'a', kind: 'text', label: 'A' }];
  await d.t.load([
    {
      when: { lastUserIncludes: 'Chart the reef' },
      ...turn([call('ask_user', { title: 'Which?', fields })]),
    },
  ]);
  const task = await d.task('Chart the reef', { assigneeAgentId: ada as `agt_${string}` });
  await d.until(async () => (await d.get(task.id)).status === 'needs-you');
  await restored(d);
  expect(d.runsOf(task.id)).toMatchObject([{ status: 'cancelled' }]);
  expect(await d.get(task.id)).toMatchObject({ status: 'in-progress' });
  expect(d.codes(task.id)).toContain('::resumed');
});
