import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import { desktopFixture, turn } from './m4-fixture';
import { gitLabProject } from './m6-gitlab-project-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
it('R4022: keep the local note pending until the project has an eligible reviewer', async () => {
  const { app, tree, repoId, root, code } = await gitLabProject(desktop, 'sha1', () =>
    Response.json([]),
  );
  const { agent } = await app.chat();
  await code.updateProject({ repoId, reviewerAgentId: agent.id });
  const scope = tree.id;
  const path = 'a.md';
  await writeFile(join(root, path), 'first\nsecond\nthird\n');
  const { value: note } = await code.addNote({
    scope,
    path,
    line: 2,
    side: 'new',
    body: 'Review the second line',
  });
  const send = () => code.sendNotes({ scope, noteIds: [note.id] });
  const saved = () => code.listNotes({ scope });
  app.db.prepare("update agents set state='archived' where id=?").run(agent.id);
  const result = await send().catch((e: unknown) => e);
  expect(result).toMatchObject({ code: 'code.no_session' });
  expect(await saved()).toMatchObject([{ id: note.id, sentToAgent: false }]);
  expect(app.db.prepare('select id from runs').all()).toEqual([]);
  const reviewer = (await app.chat('Active reviewer')).agent;
  await code.updateProject({ repoId, reviewerAgentId: reviewer.id });
  await app.load([turn([{ text: 'Feedback received' }])]);
  const { value } = await send();
  const runId = app.db
    .prepare('select id from runs where session_id=? and agent_id=?')
    .pluck()
    .get(value.sessionId, reviewer.id);
  if (typeof runId !== 'string') throw new Error('Missing reviewer run');
  await app.waitForRun(runId);
  expect(app.db.prepare('select id from runs').pluck().all()).toEqual([runId]);
  expect(await saved()).toMatchObject([{ id: note.id, sentToAgent: true }]);
});
