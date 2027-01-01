import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasBwrap } from '../../../../test/fixtures/bwrap';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { programOf } from './m10-host-agent-fixture';
import { key, realGit, withHostProject } from './m10-projects-fixture';

/** A repository on a host belongs to a stranger: nothing of it runs (L20 §5.2, L09 §5.9). */

const hostProject = withHostProject(() => startFakeProviderServer([...defaultRoutes]));

/** Everything in a configuration that names a program. */
const hostile = (marker: string) => `
[core]
	fsmonitor = touch ${marker}
	pager = touch ${marker}
	editor = touch ${marker}
	sshCommand = touch ${marker}
	askPass = touch ${marker}
[diff]
	external = touch ${marker}
[diff "x"]
	command = touch ${marker}
	textconv = touch ${marker}
[filter "x"]
	clean = touch ${marker}
	smudge = touch ${marker}
	process = touch ${marker}
	required = true
[merge "x"]
	driver = touch ${marker}
[alias]
	status = !touch ${marker}
[credential]
	helper = "!touch ${marker}"
[commit]
	gpgSign = true
[gpg]
	program = touch ${marker}
[gc]
	auto = 1
`;

describe.skipIf(process.platform === 'win32')('a hostile repository on an SSH host', () => {
  it('L20 AC 3 on a host: review, status and diff start no program of the repository', async () => {
    const { code, add, trust, root, home } = await hostProject();
    const marker = join(home, 'ran');
    writeFileSync(join(root, '.git', 'config'), hostile(marker), { flag: 'a' });
    writeFileSync(join(root, '.gitattributes'), '* diff=x filter=x merge=x\n');
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
    for (const hook of ['pre-commit', 'post-checkout', 'post-index-change', 'fsmonitor-watchman'])
      writeFileSync(join(root, '.git', 'hooks', hook), `#!/bin/sh\ntouch ${marker}\n`, {
        mode: 0o755,
      });
    writeFileSync(join(root, 'one.txt'), 'changed\n');
    const repo = await add();
    const worktreeId = repo.worktrees[0]?.id ?? 'wtr_none';
    const { preview } = await code.getRepo({ repoId: repo.id, preview: true });
    expect(JSON.stringify(preview)).toContain('fsmonitor');
    expect(existsSync(marker)).toBe(false);
    // Without trust there is no commit and nothing that a filter would see.
    await expect(
      code.commit({ worktreeId, message: 'x', idempotencyKey: key() }),
    ).rejects.toMatchObject({ code: 'code.untrusted' });

    await trust(repo.id);
    const { changes } = await code.sourceControl({ worktreeId });
    expect(changes.map(({ path }) => path)).toContain('one.txt');
    await code.log({ worktreeId });
    const { hunks } = await code.diff({ worktreeId, path: 'one.txt', staged: false });
    expect(hunks).toHaveLength(1);
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(!hasBwrap)(
    'L20 §5.2 on a host: a hook works in its checkout and nowhere else',
    async () => {
      const { code, ready, root, home, git } = await hostProject({ sandbox: 'real' });
      const marker = join(home, 'ran');
      const hook = join(root, '.git', 'hooks', 'pre-commit');
      mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\ntouch inside && touch ${marker}\n`, { mode: 0o755 });
      const head = await git(root, 'rev-parse', 'HEAD');
      const { repoId, worktreeId } = await ready();
      writeFileSync(join(root, 'one.txt'), 'changed\n');
      await code.stage({ worktreeId, paths: ['one.txt'] });
      const commit = () => code.commit({ worktreeId, message: 'x', idempotencyKey: key() });
      await expect(commit()).rejects.toMatchObject({ code: 'git.hook_failed' });
      expect(existsSync(join(root, 'inside'))).toBe(true);
      expect(existsSync(marker)).toBe(false);
      expect(await git(root, 'rev-parse', 'HEAD')).toBe(head);

      // Another program in the hook is another decision of the person.
      writeFileSync(hook, `#!/bin/sh\ntouch inside\n`);
      await expect(commit()).rejects.toMatchObject({ code: 'code.git_config_changed' });
      const { preview } = await code.getRepo({ repoId, preview: true });
      await code.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' });
      const { value } = await commit();
      expect(await git(root, 'rev-parse', 'HEAD')).toBe(value.sha);
    },
  );

  it('a .git file and a link that lead somewhere else are no checkout of the project', async () => {
    const { code, ready, add, root, home, git } = await hostProject();
    const { repoId, worktreeId } = await ready();
    const other = join(home, 'work', 'other');
    mkdirSync(other);
    await git(other, 'init', '--quiet');
    const { value } = await code.createWorktree({ repoId, from: { ref: 'main' }, name: 'topic' });
    const topic = join(home, 'koda', 'worktrees', 'app', 'topic');
    // An agent of the host turns the checkout into one of another repository.
    writeFileSync(join(topic, '.git'), `gitdir: ${join(other, '.git')}\n`);
    await expect(code.sourceControl({ worktreeId: value.id })).rejects.toMatchObject({
      code: 'code.path_denied',
    });
    rmSync(topic, { recursive: true });
    symlinkSync(other, topic);
    await expect(code.sourceControl({ worktreeId: value.id })).rejects.toMatchObject({
      code: 'code.path_denied',
    });
    // A folder that says that it belongs to a repository which does not know it.
    const false_ = join(home, 'work', 'false');
    mkdirSync(false_);
    writeFileSync(join(false_, '.git'), `gitdir: ${join(root, '.git')}\n`);
    await expect(add(false_)).rejects.toMatchObject({
      code: expect.stringMatching(/^(code|git)\./) as string,
    });
    expect((await code.sourceControl({ worktreeId })).changes).toEqual([]);
  });

  it('names of the host are paths and never options', async () => {
    const { code, ready, root, git } = await hostProject();
    const { worktreeId } = await ready();
    const names = ['--output=x', ':(glob)**', '$(touch y)', "it's"];
    for (const name of names) writeFileSync(join(root, name), 'text\n');
    const { changes } = await code.sourceControl({ worktreeId });
    expect(changes.map(({ path }) => path).sort()).toEqual([...names].sort());
    // Such a file is shown, and no name that looks like an option is ever handed to Git.
    await expect(code.stage({ worktreeId, paths: names })).rejects.toMatchObject({
      code: 'git.invalid_ref',
    });
    const [option = '', ...others] = names;
    await code.stage({ worktreeId, paths: others });
    await code.commit({ worktreeId, message: '--amend', idempotencyKey: key() });
    expect(await git(root, 'log', '-1', '--format=%s')).toBe('--amend');
    expect((await git(root, 'ls-tree', '-z', '--name-only', 'HEAD')).split('\0')).toEqual(
      expect.arrayContaining(others),
    );
    expect(await git(root, 'status', '--porcelain')).toBe(`?? ${option}`);
    expect(existsSync(join(root, 'x')) || existsSync(join(root, 'y'))).toBe(false);
  });

  it('Git there has the fixed options and nothing of the environment of the host', async () => {
    const { code, ready, home, root } = await hostProject();
    const { worktreeId } = await ready();
    const seen = join(home, 'seen');
    programOf(home, 'git', `{ env; echo "ARGS $*"; } >> '${seen}'\nexec '${realGit}' "$@"`);
    writeFileSync(join(root, 'one.txt'), 'x\n');
    await code.sourceControl({ worktreeId });
    const text = readFileSync(seen, 'utf8');
    expect(text).toContain('GIT_CONFIG_NOSYSTEM=1');
    expect(text).toContain('GIT_ALLOW_PROTOCOL=\n');
    expect(text).not.toMatch(/^SSH_(?!ASKPASS=$)/m);
    for (const line of text.split('\n').filter((each) => each.startsWith('ARGS')))
      expect(line).toContain('core.fsmonitor=false');
  });

  it('a status of 1,000 files needs as many commands as one of a single file', async () => {
    const { code, ready, root, watched, commands } = await hostProject();
    const { worktreeId } = await ready();
    const git = watched();
    const cost = async () => {
      git.clear();
      const before = commands();
      const { changes } = await code.sourceControl({ worktreeId });
      return { files: changes.length, git: git.lines().length, started: commands() - before };
    };
    writeFileSync(join(root, 'file-0'), '0\n');
    const one = await cost();
    expect(one.files).toBe(1);
    for (let i = 1; i < 1_000; i += 1) writeFileSync(join(root, `file-${i}`), `${i}\n`);
    const many = await cost();
    expect(many.files).toBe(1_000);
    expect(many.git).toBeLessThanOrEqual(one.git);
    expect(many.started).toBeLessThanOrEqual(one.started + 2);
  });
});
