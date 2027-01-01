import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { programOf } from './m10-host-agent-fixture';
import { POLL } from './m4-fixture';
import { key, realGit, withHostProject } from './m10-projects-fixture';

/** Remotes and lost replies of a project on an SSH host (L20 §5.1, L24b §5.8). */

const start = withHostProject(() => startFakeProviderServer([...defaultRoutes]));

/** The `ssh` of the host leads to a folder there, as the server of a forge would. */
async function remote() {
  const rig = await start({
    outside: () => ({ network: { resolver: () => Promise.resolve(['93.184.216.34']) } }),
  });
  const { home, root, git } = rig;
  const bare = join(home, 'forge', 'app.git');
  mkdirSync(bare, { recursive: true });
  await git(bare, 'init', '--quiet', '--bare', '-b', 'main');
  const log = join(home, 'ssh.log');
  const forge = (before = '', after = '') =>
    programOf(
      home,
      'ssh',
      `printf '%s\\n' "$* agent=\${SSH_AUTH_SOCK:+yes}" >> '${log}'
for last; do :; done
case $last in *app.git*) ;; *) exit 0;; esac
${before}
cd '${join(home, 'forge')}' && eval "$(printf %s "$last" | sed "s|'/|'|")"
end=$?
${after}
exit $end`,
    );
  forge();
  await git(root, 'remote', 'add', 'origin', 'ssh://git@forge.example/app.git');
  await git(root, 'config', 'branch.main.remote', 'origin');
  await git(root, 'config', 'branch.main.merge', 'refs/heads/main');
  await git(root, 'push', '--quiet', bare, 'main');
  await git(root, 'fetch', '--quiet', bare, 'main:refs/remotes/origin/main');
  return {
    ...rig,
    bare,
    forge,
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []),
    count: () => git(root, 'rev-list', '--count', 'HEAD'),
    /** The link is lost here, and comes back after the pause of the desktop. */
    async cut<T>(work: Promise<T>): Promise<T> {
      const { t, fake, hosts, id } = rig;
      let over = false;
      const end = () => (over = true);
      work.then(end, end);
      fake.link.cut({ refuse: false });
      await expect
        .poll(
          async () => {
            if ((await hosts.state(id)) === 'backoff') t.clock.advance(5_000);
            t.clock.advance(0);
            return over;
            // An attempt to connect takes real time, while the clock of the desktop stands still.
          },
          { ...POLL, interval: 700 },
        )
        .toBe(true);
      return work;
    },
    async change(name: string, worktreeId: `wtr_${string}`) {
      writeFileSync(join(root, name), `${name}\n`);
      await rig.code.stage({ worktreeId, paths: [name] });
    },
  };
}

describe.skipIf(process.platform === 'win32')('the remote of a project on an SSH host', () => {
  it('L20 §5.5: fetch and push go from the host, with Git and the options of Koda', async () => {
    const { code, ready, git, bare, calls, change, root } = await remote();
    const { repoId, worktreeId } = await ready();
    await change('two.txt', worktreeId);
    const { value } = await code.commit({ worktreeId, message: 'second', idempotencyKey: key() });
    await code.push({ worktreeId, idempotencyKey: key() });
    expect(await git(bare, 'rev-parse', 'main')).toBe(value.sha);
    await code.fetch({ repoId });
    expect(calls().length).toBeGreaterThan(0);
    for (const line of calls()) expect(line).toMatch(/BatchMode=yes.* agent=$/);
    expect(await git(root, 'status', '--porcelain')).toBe('');
  });

  it('L24b §5.8: a push whose reply was lost is looked up, and is not sent again', async () => {
    const { code, ready, git, bare, calls, change, cut, home, forge } = await remote();
    const { worktreeId } = await ready();
    await change('two.txt', worktreeId);
    const { value } = await code.commit({ worktreeId, message: 'second', idempotencyKey: key() });
    // The forge has the commit, and its answer waits until the link is gone.
    const got = join(home, 'got');
    forge('', `case $last in *receive-pack*) touch '${got}'; sleep 1;; esac`);
    const pushing = code.push({ worktreeId, idempotencyKey: key() });
    await expect.poll(() => existsSync(got), POLL).toBe(true);
    expect((await cut(pushing)).value).toMatchObject({ ok: true });
    expect(await git(bare, 'rev-parse', 'main')).toBe(value.sha);
    expect(calls().filter((line) => line.includes('receive-pack'))).toHaveLength(1);
  });

  it('L24b §5.8: a push that the cut stopped is an error, and is not sent again', async () => {
    const { code, ready, git, bare, calls, change, cut, home, forge } = await remote();
    const { worktreeId } = await ready();
    const before = await git(bare, 'rev-parse', 'main');
    await change('two.txt', worktreeId);
    await code.commit({ worktreeId, message: 'second', idempotencyKey: key() });
    const asked = join(home, 'asked');
    forge(`case $last in *receive-pack*) touch '${asked}'; sleep 1; exit 1;; esac`);
    const pushing = code.push({ worktreeId, idempotencyKey: key() });
    await expect.poll(() => existsSync(asked), POLL).toBe(true);
    await expect(cut(pushing)).rejects.toMatchObject({ code: 'host.offline' });
    expect(await git(bare, 'rev-parse', 'main')).toBe(before);
    expect(calls().filter((line) => line.includes('receive-pack'))).toHaveLength(1);
  });

  it('L24b §5.8: a commit whose reply was lost is found again, and there is one', async () => {
    const { code, ready, git, root, change, cut, home, count } = await remote();
    const { worktreeId } = await ready();
    await change('two.txt', worktreeId);
    const made = join(home, 'made');
    programOf(
      home,
      'git',
      `case " $* " in *' commit '*) '${realGit}' "$@"; end=$?; touch '${made}'; sleep 1; exit $end;; esac
exec '${realGit}' "$@"`,
    );
    const work = code.commit({
      worktreeId,
      message: 'second  \n\n\ntext \n',
      idempotencyKey: key(),
    });
    await expect.poll(() => existsSync(made), POLL).toBe(true);
    const { value } = await cut(work);
    expect(await git(root, 'log', '-1', '--format=%H %s')).toBe(`${value.sha} second`);
    expect(await count()).toBe('2');
  });
});
