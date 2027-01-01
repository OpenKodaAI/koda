import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fingerprintOf } from '../../../../test/fake-ssh';
import { windowsHost } from '../../../../test/ssh-windows';
import { realWindows, type RealWindows } from '../../hosts/posix/testing';
import { realClock } from '../../kernel';
import { desktopFixture } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';
import { key } from './m10-projects-fixture';

/**
 * A project on a Windows host with the real Git for Windows, behind the OpenSSH Server of the runner
 * (CI job `ssh-windows`, L20 §5.1). The repository belongs to the user of the host, not to this one.
 */

const MINUTES = 60_000;
/** With the folder of a worktree in front of it, this name is longer than the 260 characters of old. */
const DEEP = [...Array.from({ length: 3 }, (_, at) => String(at).repeat(80)), 'deep.txt'].join('/');

let there: RealWindows;
beforeAll(async () => {
  there = await realWindows(false);
}, MINUTES);
afterAll(() => there?.close());

it(
  'L20 §5.1 on a real Windows host: is added, trusted, committed to and checked out again',
  { timeout: 15 * MINUTES },
  async () => {
    const { driver } = there;
    const name = `koda-project-${process.pid}`;
    const root = `${driver.home}\\${name}`;
    /** A script of the user of the host, with what it said when it fails. */
    async function own(text: string) {
      const said = await driver.script(`$ErrorActionPreference='Continue'\n${text}\n`, {
        ...{ timeoutMs: 2 * MINUTES, signal: AbortSignal.timeout(2 * MINUTES) },
      });
      if (said.code !== 0) throw new Error(`${text}\n${JSON.stringify(said)}`);
      return said.stdout.trim();
    }
    const git = (args: string) => own(`git -C '${root}' ${args}\nexit $LASTEXITCODE`);
    await own(`
git --version
git init --quiet -b main '${root}'
Set-Location '${root}'
git config core.autocrlf false
git config user.name Ada
git config user.email ada@example.invalid
[IO.File]::WriteAllText('${root}\\one.txt',"one\`ntwo\`n")
[IO.File]::WriteAllText('${root}\\AGENTS.md',"Answer briefly.\`n")
$blob=git hash-object -w one.txt
git add -A
git update-index --add --cacheinfo "100644,$blob,${DEEP}"
git commit --quiet -m first
git -c core.longpaths=true checkout --quiet -- .
exit $LASTEXITCODE`);

    const start = () => startFakeProviderServer([...defaultRoutes]);
    const t = await desktopFixture(start)(undefined, process.platform);
    const { host, port, user: username, key: file, hostKey } = windowsHost();
    const privateKey = readFileSync(file, 'utf8');
    const hosts = hostsOf(t, { privateKey, publicKey: '', fingerprint: '' });
    const id = await hosts.add('windows', { host, port, username });
    await hosts.trust(id, { hostKey: { fingerprint: fingerprintOf(hostKey) } });
    const { code } = t.client;
    // The desktop waits by its own clock, which goes on while the host works.
    let pause = () => {};
    const tick = () => {
      t.clock.advance(100);
      pause = realClock.setTimer(100, tick);
    };
    tick();
    try {
      const added = (await code.addProject({ hostId: id, path: `~\\${name}` })).value;
      expect(added).toMatchObject({ hostId: id, name, trust: 'untrusted', defaultBranch: 'main' });
      // The disk knows the folder by one name, whatever the letters that a person types.
      const typed = root.toUpperCase().replaceAll('\\', '/');
      expect((await code.addProject({ hostId: id, path: typed })).value.id).toBe(added.id);
      const { preview } = await code.getRepo({ repoId: added.id, preview: true });
      const reviewHash = preview?.reviewHash ?? '';
      const repo = (await code.trustProject({ repoId: added.id, reviewHash })).value;
      expect(repo.trust).toBe('trusted');
      const worktreeId = repo.worktrees[0]?.id ?? ('' as `wtr_${string}`);
      const changes = async (at = worktreeId) =>
        (await code.sourceControl({ worktreeId: at })).changes.map(
          ({ path, status }) => `${status} ${path}`,
        );
      expect(await changes()).toEqual([]);

      await own(`[IO.File]::WriteAllText('${root}\\two.txt',"a\`r\`nb\`r\`n")`);
      expect(await changes()).toEqual(['untracked two.txt']);
      await code.stage({ worktreeId, paths: ['two.txt'] });
      const { value } = await code.commit({ worktreeId, message: 'two', idempotencyKey: key() });
      expect(await git("log -1 '--format=%H %s'")).toBe(`${value.sha} two`);

      const tree = (
        await code.createWorktree({ repoId: repo.id, from: { ref: 'main' }, name: 'topic' })
      ).value;
      // Were the deep file missing, it would be a change.
      expect(await changes(tree.id)).toEqual([]);
      const path = `${driver.home}\\Koda\\worktrees\\${name}\\topic`;
      expect(
        (await driver.files.read(`${path}\\one.txt`, { offset: 0, length: 99 })).toString(),
      ).toBe('one\ntwo\n');
      await code.removeWorktree({ worktreeId: tree.id, force: true });
      expect(await driver.files.lstat(path)).toBeNull();
    } catch (error) {
      // The log of the job is all that a reader has.
      const names = root.toUpperCase().split('\\').slice(1);
      const facts = [
        git('status --porcelain'),
        git('worktree list'),
        git('config --list'),
        // What the disk calls each folder of the path, in the way that tier 2 asks for it.
        own(`$at='C:\\'
foreach($name in ${names.map((name) => `'${name}'`).join(',')}){
  try{ $all=[IO.Directory]::GetFileSystemEntries($at,$name) }catch{ $all=@("$_") }
  "$at $name -> $($all -join '|')"
  $at=[IO.Path]::Combine($at,$name)
}
[IO.Directory]::GetFileSystemEntries('${root}','.git')
exit 0`),
        ...[root, root.toUpperCase(), `${root}\\.git`].map((path) => driver.files.realpath(path)),
      ];
      const rows = t.db.prepare('select path, state, branch from worktrees').all();
      const said = await Promise.all(facts.map((fact) => fact.catch(String)));
      console.error([...said, JSON.stringify(rows)].join('\n'));
      throw error;
    } finally {
      pause();
      await own(`cmd.exe /d /c rmdir /s /q "\\\\?\\${root}"`).catch(() => undefined);
    }
  },
);
