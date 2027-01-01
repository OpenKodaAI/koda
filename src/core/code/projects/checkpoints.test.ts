import { readFile, readdir, writeFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect, onTestFinished as finish } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { fixture } from './fixture';
import { checkpoints } from './checkpoints';
describe.each(['sha1', 'sha256'] as const)('%s private index', (format) => {
  it.each([false, true])(
    'L20 AC 26: expiry after publishing only cleans up the still-owned ref (replaced %s)',
    async (replaced) => {
      const t = migratedTestDb();
      finish(() => t.close());
      const { deps, copy, git, root } = await fixture(t, format);
      const head = await git('rev-parse', 'HEAD');
      const index = join(root, '.git', 'index');
      const before = await readFile(index);
      const run = deps.git.run;
      let published = '';
      deps.git.run = async (input) => {
        const result = await run(input);
        if (input.argv[0] === 'update-ref' && !input.argv.includes('-d')) {
          const ref = input.argv.find((arg) => arg.startsWith('refs/koda/checkpoints/'));
          if (!ref) throw new Error('missing checkpoint ref');
          published = ref;
          if (replaced) await git('update-ref', ref, head);
          t.clock.advance(2001);
        }
        return result;
      };
      const cp = checkpoints(deps, () => copy);
      await expect(
        cp.createCheckpoint(copy.worktreeId, { sessionId: t.ids.next('ses'), label: 'run-start' }),
      ).rejects.toMatchObject({ code: 'code.checkpoint_timeout' });
      expect(published).not.toBe('');
      expect(await git('for-each-ref', '--format=%(objectname)', published)).toBe(
        replaced ? head : '',
      );
      expect(await readdir(join(deps.runTempRoot, 'checkpoints'))).toEqual([]);
      expect((await readFile(index)).equals(before)).toBe(true);
      expect(await git('rev-parse', 'HEAD')).toBe(head);
    },
  );

  it('L20 AC 26 / L06 AC 21 / L06 AC 22: captures dirty work, reviews current bytes and restores only requested paths', async ({
    onTestFinished,
  }) => {
    const t = migratedTestDb();
    onTestFinished(() => t.close());
    const { deps, copy, root, git } = await fixture(t, format);
    const cp = checkpoints(deps, () => copy);
    const id = copy.worktreeId;
    const { sessionId, runId } = seedToolRun(t);
    const a = join(root, 'a.md'),
      b = join(root, 'b.md'),
      large = join(root, 'large');
    await writeFile(a, 'staged');
    await git('add', '--', 'a.md');
    const index = join(root, '.git', 'index'),
      before = await readFile(index),
      head = await git('rev-parse', 'HEAD');
    await writeFile(a, 'start');
    await writeFile(large, '');
    await truncate(large, 20 * 1024 * 1024);
    const start = await cp.createCheckpoint(id, { sessionId, label: 'run-start' });
    expect(start.skipped).toEqual([{ path: 'large', size: 20 * 1024 * 1024 }]);
    await writeFile(a, 'end');
    await writeFile(b, 'new');
    const end = await cp.createCheckpoint(id, { sessionId, label: 'run-end' });
    const checkpoint = t.ids.next('chk');
    const latest = t.ids.next('chk');
    t.db.write(({ conn }) => {
      const add = conn.prepare(
        "insert into checkpoints(id,session_id,run_id,kind,worktree_id,ref,tree_sha,end_tree_sha,status,created_at) values(?,?,?,'git',?,?,?,?,'ok',0)",
      );
      add.run(checkpoint, sessionId, runId, id, start.ref, start.treeSha, start.treeSha);
      add.run(latest, sessionId, runId, id, end.ref, end.treeSha, end.treeSha);
    });
    const paths = await cp.changedPaths(id, start.treeSha, end.treeSha);
    expect(paths).toEqual(['a.md', 'b.md']);
    await writeFile(a, 'after');
    const other = join(root, 'other');
    await writeFile(other, 'user');
    const restore = (force: boolean, expectedConflictDigest?: string) =>
      cp.restoreCheckpoint(id, start.ref, {
        paths: [...paths, 'other'],
        force,
        endTreeSha: end.treeSha,
        ...(expectedConflictDigest ? { expectedConflictDigest } : {}),
      });
    t.db.write(({ conn }) =>
      conn
        .prepare('update checkpoints set worktree_id=? where id=?')
        .run(t.ids.next('wtr'), latest),
    );
    await expect(restore(false)).rejects.toMatchObject({ code: 'rewind.no_checkpoint' });
    t.db.write(({ conn }) =>
      conn.prepare('update checkpoints set worktree_id=? where id=?').run(id, latest),
    );
    const first = await restore(false).catch((e) => e);
    expect(first).toMatchObject({
      code: 'rewind.conflict',
      messageRef: { params: { paths: 'a.md', count: 1 } },
    });
    await writeFile(a, 'after again');
    const second = await restore(true, first.messageRef.params.digest).catch((e) => e);
    expect(second).toMatchObject({ code: 'rewind.conflict' });
    await restore(true, second.messageRef.params.digest);
    expect(await readFile(a, 'utf8')).toBe('start');
    await expect(readFile(b)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(other, 'utf8')).toBe('user');
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect((await readFile(index)).equals(before)).toBe(true);
    await git('update-ref', start.ref, end.ref);
    await expect(restore(false)).rejects.toMatchObject({ code: 'rewind.no_checkpoint' });
    await expect(
      cp.createCheckpoint(id, { sessionId, label: 'run-end', deadlineMs: 0 }),
    ).rejects.toMatchObject({ code: 'code.checkpoint_timeout' });
  });
});

it('L20 AC 26: retain 200 starts and ends per session plus roots of unpruned checks', async () => {
  const { staleRefs } = await import('./checkpoints');
  const session_id = 'ses_' + 'A'.repeat(26);
  const now = 1000000000000;
  function name(at: number, kind: string) {
    return 'refs/koda/checkpoints/' + session_id + '/' + at + '-' + 'B'.repeat(26) + '-' + kind;
  }
  const records = Array.from({ length: 202 }, (_, i) =>
    ['start', 'end'].map((kind) => name(now + i, kind) + ' commit ' + i),
  ).flat();
  const ref = name(now, 'start');
  const active = [{ session_id, ref, end_tree_sha: '0' }];
  const expired = staleRefs(records.join('\n'), active, now);
  expect(expired.map((r) => r.ref)).toEqual([name(now + 1, 'end'), name(now + 1, 'start')]);
  const old = staleRefs(records.join('\n'), active, now + 31 * 86400000);
  expect(old).toHaveLength(402);
  expect(old.map((r) => r.ref)).not.toContain(ref);
  expect(old.map((r) => r.ref)).not.toContain(name(now, 'end'));
  const retained = name(now, 'end');
  const duplicate = name(now + 1, 'end');
  const toPrune = staleRefs(
    [retained + ' first 0', duplicate + ' second 0'].join('\n'),
    [{ session_id, ref, end_tree_sha: '0', end_ref: retained }],
    now + 31 * 86400000,
  );
  expect(toPrune).toEqual([{ ref: duplicate, oid: 'second' }]);
});
