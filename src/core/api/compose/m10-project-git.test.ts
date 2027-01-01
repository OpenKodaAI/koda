import { execFile } from 'node:child_process';
import { appendFile, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { TEST_TLS } from '../../../../test/fake-provider-http';
import { startForge } from '../../../../test/fixtures/git-forge';
import { fakeWindows, hasPowerShell, windowsName } from '../../hosts/posix/testing';
import { realClock } from '../../kernel';
import { createSshWorkspace, rootsGuard, type HostProcessEnv } from '../../workspace';
import { hostGit } from './m10-project-git';
import { knowledgeDesktop } from './m5-knowledge-fixture';
import type { Projects } from './m6-workspace';

const run = promisify(execFile);

/** An account of a forge on this computer, with a token that nobody has seen. */
async function account(portOf: (token: string) => Promise<number>) {
  const { state, tokenForm, add, t } = await knowledgeDesktop();
  const accountId = add('github', []);
  const methodIndex = state.catalogue.get('github').auth.findIndex((m) => m.type === 'token');
  const { requestId, synthetic: token } = await tokenForm('github');
  const origin = `https://${TEST_TLS.host}:${await portOf(token)}`;
  state.k.db.write((tx) => {
    const refs = state.secrets.store.claimForm(
      tx,
      requestId,
      { ownerKind: 'account', ownerId: accountId },
      { allowedOrigins: [origin] },
    );
    tx.conn
      .prepare(
        "update integration_accounts set auth_method='token',secret_ref=?,base_url=?,granted_scopes='repo' where id=?",
      )
      .run(refs.token, origin, accountId);
    tx.conn
      .prepare(
        'update integration_connection_details set fields_json=?,method_index=? where account_id=?',
      )
      .run(JSON.stringify(refs), methodIndex, accountId);
  });
  return { accountId, origin, token, state, t };
}

it.runIf(hasPowerShell)(
  'L20 AC 41: a push of a project on a Windows host gives the token to the Git that pushes, and to nothing else',
  { timeout: 120_000 },
  async () => {
    const host = await fakeWindows('powershell');
    onTestFinished(() => host.close());
    const apart = join(host.home, '..', 'forge');
    let forge!: Awaited<ReturnType<typeof startForge>>;
    const { accountId, origin, token, state, t } = await account(async (password) => {
      forge = await startForge(apart, { username: 'x-access-token', password });
      onTestFinished(forge.close);
      return forge.port;
    });
    const cwd = join(host.home, 'work');
    await run('git', ['init', '-q', '-b', 'main', cwd]);
    const me = ['-c', 'user.name=Ada', '-c', 'user.email=ada@local.invalid'];
    await run('git', ['-C', cwd, ...me, 'commit', '-q', '--allow-empty', '-m', 'one']);
    await appendFile(
      join(cwd, '.git', 'config'),
      `[remote "origin"]\nurl = ${origin}/org/repo.git\n[remote "other"]\nurl = https://other.invalid:${forge.port}/org/repo.git\n`,
    );

    // Git of the host says what it was started with, what all other programs were, and whether the
    // secret of its environment is in a file. Then it goes on, with the forge of this computer.
    const cert = join(apart, 'cert.pem');
    await writeFile(cert, TEST_TLS.cert);
    const [seen, lines, found] = ['seen', 'lines', 'found'].map((name) => join(apart, name)) as [
      string,
      string,
      string,
    ];
    for (const file of [seen, lines, found]) await writeFile(file, '');
    const real = (await run('which', ['git'])).stdout.trim();
    await writeFile(
      join(host.home, '..', 'bin', 'git.exe'),
      `#!/bin/sh
cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' >> '${lines}'
secret=$(env | sed -n 's/^KODA_[0-9A-F]*_P=//p')
printf '%s %s\\n' "\${secret:+secret}" "$*" >> '${seen}'
[ -z "$secret" ] || printf '%s\\n' "$secret" | grep -rlF -f - '${host.home}' >> '${found}'
for a; do
  shift
  case $a in http.curloptResolve=?*) a="\${a%:*}:127.0.0.1" ;; esac
  set -- "$@" "$a"
done
GIT_SSL_CAINFO='${cert}' exec '${real}' "$@"
`,
      { mode: 0o755 },
    );

    const { k } = state;
    const audited: unknown[] = [];
    const driver = () => Promise.resolve(host.driver);
    const nothing = () => undefined;
    const processes: HostProcessEnv = {
      ...{ clock: realClock, driver, next: driver, whenUp: driver },
      variables: () => Promise.resolve({}),
      rows: {
        newId: () => k.ids.next('prc'),
        expected: nothing,
        started: nothing,
        ended: nothing,
        left: nothing,
      },
      audit: (entry) => audited.push(entry),
    };
    const ws = createSshWorkspace({
      hostId: host.driver.hostId,
      guard: rootsGuard({ readRoots: [], writeRoots: [windowsName(cwd)], denylist: [] }),
      token: () => k.ids.ulid(),
      processes,
      facts: () => ({ watch: 'polling', darwin: false, windows: true }),
      sandbox: 'unsandboxed',
      pollMs: () => 200,
      forward: () => Promise.reject(new Error('no port is asked for')),
    });
    const resolver = async () => ['8.8.8.8'];
    const git = hostGit(
      { ...k, ports: { ...k.ports, network: { ...k.ports.network, resolver } } },
      {
        hostId: host.driver.hostId,
        workspace: ws,
        room: () => ws,
        denylist: () => [],
        driver,
        forwards: () => false,
        accounts: { accounts: state.accounts },
        projects: () => ({ assertAccount: () => undefined }) as unknown as Projects,
      },
    );
    const push = (remote: string) =>
      git.run({
        cwd: windowsName(cwd),
        signal: new AbortController().signal,
        argv: ['push', '--end-of-options', remote, 'HEAD:refs/heads/main'],
        transfer: { direction: 'push', remote, accountId, repoId: 'rep_x' },
      });
    const withSecret = async () =>
      (await readFile(seen, 'utf8')).split('\n').filter((line) => line.startsWith('secret'));

    await expect(push('other')).rejects.toMatchObject({ code: 'git.credential_host_mismatch' });
    expect(await withSecret()).toEqual([]);
    expect(forge.asked).toEqual([]);

    await push('origin');
    const at = async (folder: string, name: string) =>
      (await run('git', ['-C', folder, 'rev-parse', name])).stdout;
    expect(await at(forge.repo, 'main')).toBe(await at(cwd, 'HEAD'));
    const [own, ...more] = await withSecret();
    expect(more).toEqual([]);
    expect(own).toContain(' push ');
    expect(own).toContain('credential.helper=!f()');

    // Not in an argument, not in a file of the host while Git ran or after it, not in a log.
    expect((await readFile(lines, 'utf8')).includes(token)).toBe(false);
    expect(await readFile(found, 'utf8')).toBe('');
    for (const entry of await readdir(host.home, { recursive: true, withFileTypes: true }))
      if (entry.isFile())
        expect((await readFile(join(entry.parentPath, entry.name), 'latin1')).includes(token)).toBe(
          false,
        );
    expect(audited.length).toBeGreaterThan(0);
    expect(JSON.stringify(audited).includes(token)).toBe(false);
    const events = t.db.prepare('select payload from events').pluck().all();
    expect(JSON.stringify(events).includes(token)).toBe(false);
  },
);
