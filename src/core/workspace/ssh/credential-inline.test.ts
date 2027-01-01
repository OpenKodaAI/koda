import { execFile, spawnSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { TEST_TLS } from '../../../../test/fake-provider-http';
import { startForge } from '../../../../test/fixtures/git-forge';
import { fakeWindows, hasPowerShell, windowsName } from '../../hosts/posix/testing';
import { rootsGuard } from '../guard';
import { inlineCredential } from './credential-inline';
import { hostWorkspace } from './testing';

const TOKEN = 'canary-token-$HOME-"`x';
const answer = { username: 'x-access-token', password: TOKEN };
const url = new URL('https://forge.invalid:8443/org/repo.git');

/** What Git gets from the helper, asked by Git itself. */
function fill(request: string, given = inlineCredential(url, answer)) {
  const args = ['-c', 'credential.helper=', '-c', `credential.helper=${given.helper}`];
  const { stdout } = spawnSync('git', [...args, 'credential', 'fill'], {
    input: request,
    encoding: 'utf8',
    env: { PATH: process.env['PATH'], GIT_TERMINAL_PROMPT: '0', ...given.env },
  });
  return stdout;
}

it.skipIf(process.platform === 'win32')('answers Git for its address and for no other one', () => {
  const mine = 'protocol=https\nhost=forge.invalid:8443\n';
  expect(fill(`${mine}\n`)).toContain(`username=x-access-token\npassword=${TOKEN}\n`);
  for (const other of [
    'protocol=https\nhost=forge.invalid\n',
    'protocol=http\nhost=forge.invalid:8443\n',
    'protocol=https\nhost=forge.invalid:84430\n',
    'protocol=https\nhost=other.invalid\npath=forge.invalid:8443\n',
  ])
    expect(fill(`${other}\n`)).not.toContain('canary');

  const { helper, env } = inlineCredential(url, answer);
  const words = (word: string, input = `${mine}\n`) =>
    spawnSync('sh', ['-c', `${helper.slice(1)} ${word}`], { input, env, encoding: 'utf8' }).stdout;
  expect(words('get')).toContain(TOKEN);
  expect(words('store') + words('erase')).toBe('');
  expect(words('get', `${mine}host=forge.invalid:8443\n\n`)).toBe('');
  expect(helper).not.toContain('canary');
});

it('takes no address and no token that would change the line', () => {
  for (const bad of ['http://forge.invalid/', 'https://[::1]/'])
    expect(() => inlineCredential(new URL(bad), answer)).toThrow(
      expect.objectContaining({ code: 'git.credential_host_mismatch' }),
    );
  for (const password of ['', 'a\nhost=other.invalid', 'a\0'])
    expect(() => inlineCredential(url, { ...answer, password })).toThrow(
      expect.objectContaining({ code: 'git.auth_failed' }),
    );
  const [a, b] = [inlineCredential(url, answer), inlineCredential(url, answer)];
  expect(Object.keys(a.env)).not.toEqual(Object.keys(b.env));
});

it.runIf(hasPowerShell)(
  'L20 AC 41: a push from a tier-2 Windows host gets the token inline, in no argument and no file',
  { timeout: 120_000 },
  async () => {
    const host = await fakeWindows('powershell');
    onTestFinished(() => host.close());
    expect((await host.driver.traits()).windows).toMatchObject({ gitCredential: 'env' });
    const run = promisify(execFile);
    const apart = join(host.home, '..', 'forge');
    const cwd = join(host.home, 'work');
    const { port, asked, repo, close } = await startForge(apart, answer);
    onTestFinished(close);
    await run('git', ['init', '-q', '-b', 'main', cwd]);
    const me = ['-c', 'user.name=Ada', '-c', 'user.email=ada@local.invalid'];
    await run('git', ['-C', cwd, ...me, 'commit', '-q', '--allow-empty', '-m', 'one']);
    const cert = join(apart, 'cert.pem');
    await writeFile(cert, TEST_TLS.cert);

    // The Git of the host first says what every process of it was started with.
    const seen = join(apart, 'seen');
    const real = (await run('which', ['git'])).stdout.trim();
    await writeFile(
      join(host.home, '..', 'bin', 'git.exe'),
      `#!/bin/sh\ncat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' >> '${seen}'\nexec '${real}' "$@"\n`,
      { mode: 0o755 },
    );
    const { ws } = hostWorkspace(
      host.driver,
      rootsGuard({ readRoots: [], writeRoots: [windowsName(cwd)], denylist: [] }),
    );
    async function push(to: string, own = `${TEST_TLS.host}:${port}`) {
      const { helper, env } = inlineCredential(new URL(`https://${own}/`), answer);
      const settings = [
        `http.curloptResolve=${TEST_TLS.host}:${port}:127.0.0.1`,
        `http.sslCAInfo=${cert}`,
        'http.proxy=',
        'core.askPass=',
        'credential.helper=',
        `credential.helper=${helper}`,
      ].flatMap((one) => ['-c', one]);
      const remote = `https://${to}:${port}/org/repo.git`;
      const handle = await ws.exec('git', [...settings, 'push', '-q', remote, 'main'], {
        ...{ cwd: windowsName(cwd), timeoutMs: 60_000, signal: new AbortController().signal },
        env: { ...env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      });
      const said = await text(Readable.from(handle.output));
      return { said, code: (await handle.exited).exitCode };
    }

    // A line that may answer for another forge says nothing to this one.
    const before = await push(TEST_TLS.host, 'other.invalid');
    expect(before.code).not.toBe(0);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter(Boolean)).toEqual([]);

    expect(await push(TEST_TLS.host)).toEqual({ said: '', code: 0 });
    const at = async (folder: string, name: string) =>
      (await run('git', ['-C', folder, 'rev-parse', name])).stdout;
    expect(await at(repo, 'main')).toBe(await at(cwd, 'HEAD'));

    const lines = await readFile(seen, 'utf8');
    expect(lines).toContain('credential.helper=!f()');
    expect(lines).not.toContain('canary');
    for (const name of await readdir(host.home, { recursive: true, withFileTypes: true }))
      if (name.isFile())
        expect(await readFile(join(name.parentPath, name.name), 'latin1')).not.toContain('canary');
  },
);
