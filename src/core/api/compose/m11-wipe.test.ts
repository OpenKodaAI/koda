import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { localCheckout } from './m6-checkout-fixture';

/** "Delete everything" (L02 §5.11) in the whole Core: what works then, and what Koda made. */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const wipe = (t: Desktop, alsoWorkspaceFiles: boolean) => {
  t.dialogs.confirmed = true;
  return t.client.storage.wipe({ confirm: 'delete-all', alsoWorkspaceFiles });
};
const statusOf = (t: Desktop, runId: string) =>
  t.db.prepare('select status from runs where id = ?').pluck().get(runId);

it('L02 §5.11 step 1: no run works on while its data is deleted, and none begins', async () => {
  const t = await desktop();
  const { conversationId } = await t.chat();
  await t.load([turn([{ text: 'Late.', delayMs: 3_600_000 }]), turn([{ text: 'Next.' }])]);
  const send = async (text: string) =>
    (await t.client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'queue' })).value
      .runId;
  const first = await send('Take your time');
  await expect.poll(async () => (await t.calls()).length).toBe(1);
  const second = await send('And then this');

  await wipe(t, false);
  expect(statusOf(t, first)).toBe('interrupted');
  expect(statusOf(t, second)).toBe('queued');
  t.clock.advance(60_000);
  expect(await t.calls()).toHaveLength(1);
});

it('L02 §5.11 step 6: takes the checkouts that Koda made, and leaves those of the person', async () => {
  const t = await desktop();
  const { repoId, git, root } = await localCheckout(t, 'sha1');
  const mine = join(dirname(root), 'by-hand');
  await git('worktree', 'add', '-b', 'by-hand', mine);
  await t.client.code.getRepo({ repoId });
  const { value: made } = await t.client.code.createWorktree({
    repoId,
    from: { ref: 'main' },
    name: 'made',
  });
  const path = t.db.prepare('select path from worktrees where id = ?').pluck().get(made.id);
  if (typeof path !== 'string') throw new Error('No checkout');
  // What nobody committed goes too: the person asked for it.
  writeFileSync(join(path, 'draft.md'), 'draft');
  mkdirSync(join(path, 'folder'));

  const { value } = await wipe(t, true);
  expect(value.results).toContainEqual({ step: 'workspace', target: 'made', ok: true });
  expect(existsSync(path)).toBe(false);
  expect(existsSync(dirname(path))).toBe(false);
  expect(existsSync(join(root, 'a.md'))).toBe(true);
  expect(existsSync(mine)).toBe(true);
  const left = (await git('worktree', 'list', '--porcelain')).match(/^worktree /gm);
  expect(left).toHaveLength(2);
  // Its commits are the person's.
  expect(await git('branch', '--list', made.branch)).toContain(made.branch);
});

it('L02 §5.11 step 6: keeps the checkouts when only the data goes', async () => {
  const t = await desktop();
  const { repoId } = await localCheckout(t, 'sha1');
  const { value: made } = await t.client.code.createWorktree({
    repoId,
    from: { ref: 'main' },
    name: 'made',
  });
  const path = t.db.prepare('select path from worktrees where id = ?').pluck().get(made.id);
  const { value } = await wipe(t, false);
  expect(value.results.filter(({ step }) => step === 'workspace')).toEqual([]);
  expect(existsSync(String(path))).toBe(true);
});
