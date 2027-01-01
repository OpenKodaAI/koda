import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { localCheckout } from './m6-checkout-fixture';
import { gitLabProject } from './m6-gitlab-project-fixture';
import { statusWindow } from './m8-status-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it.each(['sha1', 'sha256'] as const)(
  'L22 AC 16: the bar follows the head of the focused %s worktree, detached included',
  async (format) => {
    const t = await desktop();
    const { repoId, worktreeId, git, root } = await localCheckout(t, format);
    const window = await statusWindow(t, { focus: { worktreeId } });
    await window.shows({ branch: 'main', worktreeId });

    await git('switch', '-c', 'topic');
    await window.shows({ branch: 'topic' });

    await git('switch', '--detach');
    const first = await git('rev-parse', 'HEAD');
    expect(first).toHaveLength(format === 'sha1' ? 40 : 64);
    await window.shows({ branch: first.slice(0, 7) });

    await writeFile(join(root, 'a.md'), 'next\n');
    await git('commit', '-am', 'next');
    const second = await git('rev-parse', 'HEAD');
    await window.shows({ branch: second.slice(0, 7) });

    // A commit in a linked worktree changes only the directory of the main one.
    const { value: linked } = await t.client.code.createWorktree({
      repoId,
      from: { ref: 'main' },
      name: 'linked',
    });
    const { root: other } = t.db
      .prepare('select path as root from worktrees where id = ?')
      .get(linked.id) as { root: string };
    await t.client.status.setFocus({ clientId: 'in-process', worktreeId: linked.id });
    await window.shows({ branch: linked.branch, worktreeId: linked.id });
    await git('-C', other, 'switch', '--detach');
    await git('-C', other, 'commit', '--allow-empty', '-m', 'linked');
    const third = await git('-C', other, 'rev-parse', 'HEAD');
    await window.shows({ branch: third.slice(0, 7) });
    // A project without a forge has no checks to show.
    expect(window.now()).not.toHaveProperty('ci');

    await t.client.status.setFocus({ clientId: 'in-process' });
    t.clock.advance(300);
    await expect.poll(() => 'branch' in window.now()).toBe(false);
  },
);

it('L22 §5.2: each window sees its own focus, and a chat stands for its worktree', async () => {
  const t = await desktop();
  const { worktreeId } = await localCheckout(t, 'sha1');
  const { agent } = await t.chat('Focus');
  const { value: chat } = await t.client.conversations.create({
    kind: 'session',
    agentIds: [agent.id],
    worktreeId,
  });
  const one = await statusWindow(t, { focus: { conversationId: chat.id } });
  const two = await statusWindow({ client: t.other, clock: t.clock }, { clientId: 'two' });
  await one.shows({ branch: 'main', worktreeId });
  expect(two.now()).not.toHaveProperty('branch');
  expect(await t.client.status.snapshot({ focus: { worktreeId } })).toMatchObject({
    branch: 'main',
    worktreeId,
  });
  expect(await t.client.status.snapshot({})).not.toHaveProperty('branch');
});

it('R4730: a stream that replaces another one keeps the focus that it carries', async () => {
  const t = await desktop();
  const { worktreeId } = await localCheckout(t, 'sha1');
  const focus = { worktreeId };
  const first = await statusWindow(t, { focus });
  await first.shows({ branch: 'main', worktreeId });
  // What the data layer does after `lagged`, `resync` and 45 seconds without a frame.
  await first.close();
  const next = await statusWindow(t, { focus });
  await next.shows({ branch: 'main', worktreeId });
  // The Core kept nothing of the first one: without the focus there is no branch.
  await next.close();
  const bare = await statusWindow(t);
  expect(bare.first()).not.toHaveProperty('branch');
});

it('L22 AC 17: the checks of the head, and unknown when the forge does not answer', async () => {
  let sha = '';
  let status = 'running';
  let down = false;
  const paths: string[] = [];
  const { app, git, tree } = await gitLabProject(desktop, 'sha1', (_request, path) => {
    paths.push(path);
    if (down) return new Response(null, { status: 503 });
    if (path === '/pipelines')
      return Response.json([
        {
          id: 6,
          name: 'CI',
          sha,
          ref: 'topic',
          status,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          web_url: 'https://gitlab.example/p/6',
        },
      ]);
    if (path.startsWith('/repository/commits/'))
      return Response.json({ id: sha, message: 'Fixture commit' });
    return Response.json([]);
  });
  sha = await git('rev-parse', 'HEAD');
  const window = await statusWindow(app, { focus: { worktreeId: tree.id } });
  await window.shows({ ci: 'pending' }, 5_000);
  // The branch alone does not read the lists of the project.
  expect(paths).not.toContain('/issues');
  status = 'failed';
  await window.shows({ ci: 'failing' }, 5_000);
  status = 'success';
  await window.shows({ ci: 'passing' }, 5_000);
  down = true;
  await window.shows({ ci: 'unknown' }, 5_000);
  down = false;
  await window.shows({ ci: 'passing' }, 5_000);

  // Nobody asked for the checks of another commit yet, so there are none.
  await git('commit', '--allow-empty', '-m', 'next');
  await expect
    .poll(() => {
      app.clock.advance(300);
      return 'ci' in window.now();
    })
    .toBe(false);
});
