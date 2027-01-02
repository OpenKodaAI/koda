import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb, projectFixture } from '../../db/testing';
import type { WorkingCopy } from '../../code';
import { KodaError } from '../../kernel';
import type { StreamingSpawner } from '../../workspace';
import { gitSpawner, parentCreator } from './m6-workspace';

type Request = Parameters<StreamingSpawner['spawn']>[0];
function setup(linked = false) {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const top = realpathSync.native(t.dir);
  const mainRoot = join(top, 'primary'),
    common = join(mainRoot, '.git');
  const root = linked ? join(top, 'feature') : mainRoot;
  const gitDir = linked ? join(common, 'worktrees', 'feature') : common;
  mkdirSync(gitDir, { recursive: true });
  if (linked) {
    mkdirSync(root);
    writeFileSync(join(root, '.git'), 'gitdir: ' + gitDir + '\n');
    writeFileSync(join(gitDir, 'commondir'), '../..\n');
    writeFileSync(join(gitDir, 'gitdir'), join(root, '.git') + '\n');
  }
  const worktreeId = projectFixture(t);
  const repoId = t.db.write(
    ({ conn }) =>
      conn
        .prepare<[string, string], { repo_id: string }>(
          'UPDATE worktrees SET path=? WHERE id=? RETURNING repo_id',
        )
        .get(root, worktreeId)!.repo_id,
  );
  const target: WorkingCopy = {
    root,
    mainRoot,
    git: true,
    format: 'sha256',
    repoId,
    worktreeId,
    hostId: null,
  };
  let trusted = true;
  const started: Request[] = [];
  const base: StreamingSpawner = {
    async spawn(input) {
      started.push(input);
      throw new KodaError('tool.unavailable');
    },
  };
  let port = 49122;
  const spawner = gitSpawner(
    t,
    base,
    () => ({
      sessionTarget(id: string) {
        if (!trusted || id !== worktreeId) throw new KodaError('code.untrusted');
        return target;
      },
    }),
    async () => port,
  );
  const input: Request = {
    command: 'git',
    args: ['commit'],
    owner: 'git',
    cwd: root,
    env: {},
    stdin: 'null',
    runId: null,
    stepId: null,
    sandboxed: true,
  };
  const spawn = (change: Partial<Request> = {}) => spawner.spawn({ ...input, ...change });
  return {
    t,
    common,
    top,
    root,
    mainRoot,
    gitDir,
    target,
    spawn,
    started,
    dropPort() {
      port = 0;
    },
    revoke() {
      trusted = false;
    },
  };
}
it.each([false, true])(
  'L20 §5.6: the Git child profile protects the verified Git directories, linked=%s',
  async (linked) => {
    const { spawn, root, mainRoot, common, gitDir, started } = setup(linked);
    await expect(
      spawn({ profile: { proxyPort: 9123, readRoots: ['foreign'], writeRoots: ['foreign'] } }),
    ).rejects.toMatchObject({ code: 'tool.unavailable' });
    const profile = started[0]?.profile;
    expect(profile).toEqual({
      readRoots: [mainRoot],
      writeRoots: linked ? [root, common] : [root],
      gitDirs: linked ? [gitDir, common] : [common],
      proxyPort: 49122,
    });
  },
);
it('L20 §5.6: the Git workspace checks owner, program, checkout, trust, host and state before spawn', async () => {
  const { t, spawn, root, top, target, started, revoke } = setup();
  const denied = { code: 'code.path_denied' };
  await expect(spawn({ owner: 'tool' })).rejects.toMatchObject(denied);
  await expect(spawn({ command: 'sh', sandboxed: false })).rejects.toMatchObject(denied);
  await expect(spawn({ pty: { rows: 36, cols: 80, term: 'xterm' } })).rejects.toMatchObject(denied);
  await expect(spawn({ cwd: top })).rejects.toMatchObject(denied);
  target.root = top;
  await expect(spawn()).rejects.toMatchObject(denied);
  target.root = root;
  target.hostId = 'hst_remote';
  await expect(spawn()).rejects.toMatchObject(denied);
  target.hostId = null;
  revoke();
  await expect(spawn()).rejects.toMatchObject({ code: 'code.untrusted' });
  t.db.write(({ conn }) =>
    conn.prepare("update worktrees set state='archiving' where id=?").run(target.worktreeId),
  );
  await expect(spawn()).rejects.toMatchObject(denied);
  expect(started).toEqual([]);
});
it('L20 §5.6: a linked checkout cannot authorize an unrelated Git directory', async () => {
  const { spawn, root, top, started, gitDir } = setup(true);
  const foreign = join(top, 'other');
  mkdirSync(foreign);
  writeFileSync(join(gitDir, 'commondir'), foreign + '\n');
  await expect(spawn()).rejects.toMatchObject({ code: 'code.path_denied' });
  writeFileSync(join(root, '.git'), 'gitdir: ' + join(top, 'missing') + '\n');
  await expect(spawn()).rejects.toMatchObject({ code: 'code.path_denied' });
  expect(started).toEqual([]);
});
it('L20 §5.6: a missing sandbox bridge never downgrades a hook to an unrestricted spawn', async () => {
  const { dropPort, started, spawn } = setup();
  dropPort();
  await expect(spawn()).rejects.toMatchObject({ code: 'code.path_denied' });
  expect(started).toEqual([]);
});
it('L20 §5.6: an ordinary Git inspection has no implicit execution rights', async () => {
  const { spawn, revoke, started } = setup();
  revoke();
  await expect(spawn({ sandboxed: false, args: ['config', '--list'] })).rejects.toMatchObject({
    code: 'tool.unavailable',
  });
  expect(started[0]?.profile).toBeUndefined();
});

it('L20 AC 4: creating missing parents checks the exact target, denylist and grant at each step', async () => {
  const { t, top } = setup();
  const target = join(top, 'trees', 'new', 'repo');
  const denied = join(top, 'forbidden');
  const create = parentCreator(
    { clock: t.clock, token: () => t.ids.ulid(), trashDir: join(top, 'trash'), sandbox: 'active' },
    () => [denied],
  );
  const revoked = join(top, 'revoked', 'repo');
  let checks = 0;
  await expect(
    create(revoked, () => {
      if (++checks > 1) throw new KodaError('code.untrusted');
    }),
  ).rejects.toMatchObject({ code: 'code.untrusted' });
  expect(existsSync(revoked)).toBe(false);
  await expect(create(join(denied, 'repo'), () => {})).rejects.toMatchObject({
    code: 'guardrail.denylisted_path',
  });
  expect(existsSync(denied)).toBe(false);
  await create(target, () => {});
  expect(realpathSync.native(target)).toBe(target);
});
