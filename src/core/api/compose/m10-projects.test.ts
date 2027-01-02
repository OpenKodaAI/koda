import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { key, withHostProject } from './m10-projects-fixture';

/** Projects on an SSH host in the composed Core (L20 §5.1, L24b §5.7). */

const hostProject = withHostProject(() => startFakeProviderServer([...defaultRoutes]));
const coded = (code: string, params?: object) => ({ code, ...(params ? { params } : {}) });

describe.skipIf(process.platform === 'win32')(
  'a project on an SSH host',
  { timeout: 60_000 },
  () => {
    it('L24b AC 23: code.cloneOnHost refuses an address and a folder before anything starts there', async () => {
      const { code, id, commands, home, fake } = await hostProject();
      const before = commands();
      const open = fake.link.total();
      for (const url of [
        'ext::sh -c touch% /tmp/x',
        '-uext::x',
        '--upload-pack=touch x',
        'file:///etc',
        '/etc',
        'https://user:pw@forge.example/a/b.git',
        'ssh://-oProxyCommand=touch/x/y.git',
      ])
        await expect(code.cloneOnHost({ hostId: id, url }), url).rejects.toMatchObject(
          coded('git.url_refused'),
        );
      for (const dir of ['-x', '--template=/tmp', 'relative', '~other/x'])
        await expect(
          code.cloneOnHost({ hostId: id, url: 'https://forge.example/a/b.git', dir }),
          dir,
        ).rejects.toMatchObject(coded('code.path_denied'));
      expect(commands()).toBe(before);
      expect(fake.link.total()).toBe(open);
      expect(existsSync(join(home, 'koda', 'b'))).toBe(false);
    });

    it('L20 §5.1: a folder of a host is a project like one here, and the folder of a dialog is not', async () => {
      const { code, id, add, trust, root, home, git, t } = await hostProject();
      const repo = await add('~/work/app');
      expect(repo).toMatchObject({
        hostId: id,
        name: 'app',
        defaultBranch: 'main',
        trust: 'untrusted',
      });
      expect((await add(root)).id).toBe(repo.id);

      for (const hostId of ['hst_local', 'hst_01ARZ3NDEKTSV4RRFFQ69G5FAV'] as const)
        await expect(code.addProject({ hostId, path: root }), hostId).rejects.toMatchObject({
          code: expect.stringMatching(/^(?:code\.path_denied|host\.not_found)$/) as string,
        });
      const grant = await t.grant(home, 'directory');
      await expect(code.addProject({ hostId: id, path: grant })).rejects.toMatchObject(
        coded('code.path_denied'),
      );
      await expect(add('~/work')).rejects.toMatchObject(coded('git.not_a_repository'));
      await expect(add('~/.ssh')).rejects.toMatchObject(coded('code.path_denied'));
      symlinkSync(join(home, '.ssh'), join(home, 'link'));
      mkdirSync(join(home, '.ssh'), { recursive: true });
      await expect(add('~/link')).rejects.toMatchObject(coded('code.path_denied'));

      expect((await trust(repo.id)).trust).toBe('trusted');
      expect((await t.client.folders.list({})).items).toEqual([]);
      expect((await code.listRepos({})).items).toMatchObject([{ id: repo.id, trust: 'trusted' }]);
      await git(root, 'config', 'core.fsmonitor', 'touch /tmp/never');
      const worktreeId = repo.worktrees[0]?.id ?? ('' as `wtr_${string}`);
      await expect(
        code.commit({ worktreeId, message: 'x', idempotencyKey: key() }),
      ).rejects.toMatchObject(coded('code.git_config_changed'));
    });

    it('L20 §5.5, §5.6: status, stage, diff, commit, discard and stash work there', async () => {
      const { code, ready, root, git } = await hostProject();
      const { worktreeId } = await ready();
      writeFileSync(join(root, 'one.txt'), 'one\n2\n');
      writeFileSync(join(root, 'new file.txt'), 'a\nb\nc\n');
      writeFileSync(join(root, 'binary'), Buffer.from([0, 1, 2, 10]));
      const state = await code.sourceControl({ worktreeId });
      expect(state.changes.map(({ path, status, added }) => [path, status, added])).toEqual([
        ['one.txt', 'modified', 1],
        ['binary', 'untracked', 0],
        ['new file.txt', 'untracked', 3],
      ]);
      await code.stage({ worktreeId, paths: ['new file.txt'] });
      const { value } = await code.commit({
        worktreeId,
        message: 'add a file',
        idempotencyKey: key(),
      });
      expect(await git(root, 'log', '-1', '--format=%H %s %an')).toBe(
        `${value.sha} add a file Ada`,
      );

      await code.discard({ worktreeId, paths: ['one.txt', 'binary'] });
      expect(readFileSync(join(root, 'one.txt'), 'utf8')).toBe('one\ntwo\n');
      expect(existsSync(join(root, 'binary'))).toBe(false);

      writeFileSync(join(root, 'one.txt'), 'later\n');
      await code.stash({ worktreeId, message: 'for later' });
      expect(readFileSync(join(root, 'one.txt'), 'utf8')).toBe('one\ntwo\n');
      expect(await code.stashList({ worktreeId })).toMatchObject([{ files: 1 }]);
      await code.stashPop({ worktreeId, index: 0 });
      expect(readFileSync(join(root, 'one.txt'), 'utf8')).toBe('later\n');
    });

    it('L20 §5.4: a worktree is made and removed on the host', async () => {
      const { code, ready, home } = await hostProject();
      const { repoId } = await ready();
      const { value } = await code.createWorktree({ repoId, from: { ref: 'main' }, name: 'topic' });
      const path = join(home, 'koda', 'worktrees', 'app', 'topic');
      expect(readFileSync(join(path, 'one.txt'), 'utf8')).toBe('one\ntwo\n');
      writeFileSync(join(path, 'one.txt'), 'changed\n');
      expect((await code.sourceControl({ worktreeId: value.id })).changes).toMatchObject([
        { path: 'one.txt', status: 'modified' },
      ]);
      await expect(code.removeWorktree({ worktreeId: value.id })).rejects.toMatchObject(
        coded('worktree.dirty'),
      );
      await code.removeWorktree({ worktreeId: value.id, force: true });
      expect(existsSync(path)).toBe(false);
    });

    it('a folder that is gone, a host that is away and another head are three answers', async () => {
      const { code, ready, root, git, fake, id, hosts } = await hostProject();
      const { worktreeId, repoId } = await ready();
      expect((await code.sourceControl({ worktreeId })).changes).toEqual([]);
      await git(root, 'switch', '--quiet', '-c', 'other');
      expect((await code.getRepo({ repoId })).worktrees).toMatchObject([{ branch: 'other' }]);

      fake.link.cut({ refuse: true });
      await hosts.reaches(id, 'idle');
      await expect(code.sourceControl({ worktreeId })).rejects.toMatchObject(
        coded('host.unreachable'),
      );
      expect((await code.getRepo({ repoId })).worktrees).toMatchObject([{ state: 'ready' }]);
      fake.link.restore();

      renameSync(root, `${root}-moved`);
      await expect(code.sourceControl({ worktreeId })).rejects.toMatchObject(
        coded('code.worktree_not_found'),
      );
      expect((await code.getRepo({ repoId })).worktrees).toMatchObject([{ state: 'missing' }]);
      rmSync(`${root}-moved`, { recursive: true });
    });
  },
);
