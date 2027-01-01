import { describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { setup } from './fixture';

describe.each(['sha1', 'sha256'] as const)('L20 §5.8 published %s branch', (format) => {
  it('requires a signed project, selected remote and exact live branch tip', async ({
    onTestFinished,
  }) => {
    const { p, repoId, git, deps, grants } = await setup(migratedTestDb(), format, onTestFinished);
    const { worktreeId } = p.access.primary(repoId);
    const signal = new AbortController().signal;
    const source = p.forgeSource.resolve(repoId, worktreeId);
    expect(source).toMatchObject({
      provider: 'bitbucket',
      host: 'bitbucket.org',
      path: 'acme/demo',
      format,
      repoId,
    });
    const headSha = await git('rev-parse', 'HEAD');
    const run = deps.git.run;
    let data = headSha + '\trefs/heads/main\n';
    let checks = 0;
    deps.git.run = async (input) => {
      if (!input.transfer) return run(input);
      checks++;
      expect(input.transfer).toMatchObject({ direction: 'fetch', remote: 'origin', repoId });
      expect(input.argv).toEqual([
        'ls-remote',
        '--refs',
        '--end-of-options',
        'origin',
        'refs/heads/main',
      ]);
      return { exitCode: 0, stdout: Buffer.from(data) };
    };
    const pushed = () => p.forgeSource.pushed(worktreeId, signal);
    expect(await pushed()).toEqual({ branch: 'main', headSha });
    for (data of [
      '',
      headSha + '\trefs/heads/topic\n',
      'f'.repeat(headSha.length) + '\trefs/heads/main\n',
      headSha + '\trefs/heads/main\nextra',
    ]) {
      await expect(pushed()).rejects.toMatchObject({ code: 'git.not_pushed' });
    }
    await git('remote', 'set-url', 'origin', 'https://bitbucket.org/acme/moved.git');
    await expect(pushed()).rejects.toMatchObject({ code: 'code.git_config_changed' });
    expect(checks).toBe(5);
    grants.clear();
    expect(p.forgeSource.resolve(repoId)).toBeNull();
    await expect(p.forgeSource.verify(repoId, signal)).rejects.toMatchObject({
      code: 'code.untrusted',
    });
  });
  it('rejects branch drift even when two branches have the same commit', async ({
    onTestFinished,
  }) => {
    const { p, repoId, git, deps } = await setup(migratedTestDb(), format, onTestFinished);
    const { worktreeId } = p.access.primary(repoId);
    const head = await git('rev-parse', 'HEAD');
    const run = deps.git.run;
    deps.git.run = async (input) => {
      if (!input.transfer) return run(input);
      await git('switch', '-c', 'moved');
      return { exitCode: 0, stdout: Buffer.from(head + '\trefs/heads/main\n') };
    };
    await expect(
      p.forgeSource.pushed(worktreeId, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'git.not_pushed' });
  });
});
