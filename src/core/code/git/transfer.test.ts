import { migratedTestDb } from '../../db/testing';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { KodaError } from '../../kernel';
import { matchesGitCredential } from './index';
import { transfers, url, fetch, push, transfer, reply } from './transfer-fixture';

import { setup } from './testing';

const network = transfers((format) => setup(format, migratedTestDb()));

describe.each(['sha1', 'sha256'] as const)('%s', (format) => {
  it('L20 AC 45: the helper can detect local transport changes made during a transfer', async () => {
    const { run, config, inspect, deps, state } = await network(format);
    const trustedHash = (await inspect()).gitConfigHash;
    const grant = deps.authorize;
    let check: (() => Promise<void>) | undefined;
    deps.authorize = async (input) => {
      check = input.recheck;
      return grant(input);
    };
    const exec = deps.workspace.exec;
    deps.workspace.exec = async (...args) => {
      if (args[2].env.GIT_ALLOW_PROTOCOL) {
        expect(check).toBeTypeOf('function');
        await check?.();
        await appendFile(config, '\n[http]\nproxy = https://invalid.invalid\n');
        await expect(check?.()).rejects.toMatchObject({ code: 'code.git_config_changed' });
      }
      return exec(...args);
    };
    await run(fetch, { transfer: { ...transfer, direction: 'fetch' }, trustedHash });
    expect(state.disposed).toBe(1);
  });
  it('L20 AC 7: gate the account operation on the actual installed Git config inventory', async () => {
    const { state, run, git, calls } = await network(format);
    const actual = (await git.run(['help', '--config'], 1024 * 1024)).toString();
    state.nativeHelp = true;
    const request = run(fetch, { transfer: { ...transfer, direction: 'fetch' } });
    if (/^http\.curloptresolve\r?$/im.test(actual)) {
      expect((await request).exitCode).toBe(0);
      expect(state.authorized).toBe(1);
    } else {
      await expect(request).rejects.toMatchObject({ code: 'git.version_too_old' });
      expect(state.authorized).toBe(0);
    }
    expect(calls.some(([, args]) => args.at(-2) === 'help' && args.at(-1) === '--config')).toBe(
      true,
    );
  });
  it('L20 AC 7: an HTTPS transfer requires resolution pinning before acquiring a credential', async () => {
    const { deps, state, run, operations } = await network(format);
    const invoke = deps.workspace.exec;
    deps.workspace.exec = async (...args) =>
      args[1].includes('help') ? reply(0, 'http.followRedirects\n') : invoke(...args);
    await expect(
      run(fetch, { transfer: { ...transfer, direction: 'fetch' } }),
    ).rejects.toMatchObject({ code: 'git.version_too_old' });
    expect(state.authorized).toBe(0);
    expect(operations).toHaveLength(0);
  });
  it.each(['net.unreachable', 'net.timeout'] as const)(
    'R4834: without a network (%s) Git says so, as for a host that did not answer',
    async (code) => {
      const { deps, run, operations } = await network(format);
      const attempt = () => run(fetch, { transfer: { ...transfer, direction: 'fetch' } });
      deps.authorize = () => Promise.reject(new KodaError(code));
      await expect(attempt()).rejects.toMatchObject({ code: 'git.network' });
      deps.authorize = () => Promise.reject(new KodaError('net.ssrf_blocked'));
      await expect(attempt()).rejects.toMatchObject({ code: 'net.ssrf_blocked' });
      expect(operations).toEqual([]);
    },
  );

  it('L20 AC 7, 23, 45: bind authority, reset all helpers and release the grant after success, mismatch and failure', async () => {
    const { run, state, operations, config, inspect } = await network(format);
    await appendFile(config, '[credential "https://forge.invalid:8443"]\nhelper = untrusted\n');
    const trustedHash = (await inspect()).gitConfigHash;
    await run(fetch, { transfer: { ...transfer, direction: 'fetch' }, trustedHash });
    const [, args, opts] = operations[0]!;
    expect(args).toContain('--no-recurse-submodules');
    expect(args).toContain('http.curloptResolve=forge.invalid:8443:8.8.8.8');
    expect(args.findLastIndex((a) => a.startsWith('credential.helper='))).toBeGreaterThan(
      args.indexOf('credential.https://forge.invalid:8443.helper='),
    );
    expect(opts.env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(state.disposed).toBe(1);
    state.port = 443;
    await expect(
      run(fetch, { transfer: { ...transfer, direction: 'fetch' }, trustedHash }),
    ).rejects.toMatchObject({ code: 'git.credential_host_mismatch' });
    expect(state.disposed).toBe(2);
    state.port = 8443;
    state.fail = true;
    await expect(
      run(fetch, { transfer: { ...transfer, direction: 'fetch' }, trustedHash }),
    ).rejects.toMatchObject({ code: 'git.network' });
    expect(state.disposed).toBe(3);
  });
  it('L20 AC 22, 23, 3: every push destination, proxy, upload-pack and rewrites checked before grant', async () => {
    const { run, config, state, operations } = await network(format);
    const { readFile } = await import('node:fs/promises');
    const original = await readFile(config, 'utf8');
    await appendFile(config, '[http]\nproxy = https://proxy.invalid\n');
    await run(fetch, { transfer: { ...transfer, direction: 'fetch' } });
    expect(operations[0]?.[1].filter((v) => v.startsWith('credential.helper='))).toEqual([
      'credential.helper=',
    ]);
    for (const setting of [
      'pushurl = ' + url + '\npushurl = https://other.invalid/org/repo',
      'pushurl = ext::bad',
      'uploadpack = bad',
      '[core]\ngitProxy = bad',
      '[url "file:///"]\ninsteadOf = https://',
    ]) {
      await writeFile(config, original + setting + '\n');
      await expect(run(push, { transfer })).rejects.toMatchObject({
        code: expect.stringMatching(/^git\.(credential_host_mismatch|url_refused)$/),
      });
    }
    expect(state.authorized).toBe(1);
    expect(operations.length).toBe(1);
  });
  it('R5112: a slower pace is no reason to refuse a transfer, and only the person names whom TLS trusts', async () => {
    const { run, config, root, operations } = await network(format);
    const { readFile } = await import('node:fs/promises');
    const original = await readFile(config, 'utf8');
    const global = join(root, '.gitconfig');
    const attempt = () => run(fetch, { transfer: { ...transfer, direction: 'fetch' } });
    const pace = '[http]\npostBuffer = 524288000\nlowSpeedTime = 60\n';
    const trust = '[http]\nsslCAInfo = /etc/corp.pem\n';
    await writeFile(config, original + pace);
    // Koda uses no proxy of the person, so how to sign in to one changes nothing either.
    const proxy = '[http]\nproxy = http://proxy.invalid\nproxyAuthMethod = basic\n';
    const address = '[http "https://forge.invalid:8443"]\nsslCAPath = /c\n';
    await writeFile(global, pace + trust + proxy + address);
    expect((await attempt()).exitCode).toBe(0);
    expect(operations).toHaveLength(1);
    for (const more of [trust, proxy]) {
      await writeFile(config, original + more);
      await expect(attempt()).rejects.toMatchObject({ code: 'git.url_refused' });
    }
    await writeFile(config, original);
    for (const more of ['cookieFile = /c', '[http "https://forge.invalid:8443"]\nproxy = p']) {
      await writeFile(global, `[http]\n${more}\n`);
      await expect(attempt()).rejects.toMatchObject({ code: 'git.url_refused' });
    }
    expect(operations).toHaveLength(1);
  });
  it('L03 AC 25, L20 AC 24: SSH is batch-only and gets the local agent only for the transfer', async () => {
    const { run, state, operations, deps } = await network(format, 'git@forge.invalid:org/repo');
    deps.env = { ...deps.env, GIT_SSH_COMMAND: 'untrusted' };
    state.fail = true;
    await expect(
      run(fetch, { transfer: { direction: 'fetch', remote: 'origin' } }),
    ).rejects.toMatchObject({ code: 'git.ssh_auth_failed' });
    expect(operations[0]?.[2]).toMatchObject({
      env: { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes', SSH_AUTH_SOCK: deps.env.SSH_AUTH_SOCK },
      timeoutMs: 120_000,
    });
    expect(state.authorized).toBe(0);
  });
  it('L20 AC 25, 7: rechecks trust after grant acquisition, then releases without dispatch', async () => {
    const { deps, run, inspect, config, state, operations } = await network(format);
    const trustedHash = (await inspect()).gitConfigHash;
    const grant = deps.authorize;
    deps.authorize = async (input) => {
      const result = await grant(input);
      await appendFile(config, '[http]\nproxy = changed\n');
      return result;
    };
    await expect(
      run(fetch, { transfer: { ...transfer, direction: 'fetch' }, trustedHash }),
    ).rejects.toMatchObject({ code: 'code.git_config_changed' });
    expect(state.disposed).toBe(1);
    expect(operations).toHaveLength(0);
  });
  it('L20 AC 25, 44: a new push destination during LFS upload invalidates the pending publication', async () => {
    const { run, state, config, commit, deps, operations } = await network(format);
    await commit('.gitattributes', '*.dat filter=lfs\n');
    const dispatch = deps.workspace.exec;
    deps.workspace.exec = async (...args) => {
      if (args[1].includes('lfs'))
        await appendFile(config, 'pushurl = https://other.invalid/repo\n');
      return dispatch(...args);
    };
    await expect(run(push, { transfer })).rejects.toMatchObject({
      code: 'code.git_config_changed',
    });
    expect(operations).toHaveLength(1);
    expect(state.disposed).toBe(1);
  });
  it('L20 AC 44: local Git LFS metadata and a same-repository configuration are accepted', async () => {
    const { run, config, commit, operations } = await network(format);
    await appendFile(config, '[lfs]\nrepositoryformatversion = 0\n');
    await commit('.lfsconfig', '[lfs]\nurl = ' + url + '/info/lfs\n');
    await commit('.gitattributes', '*.dat filter=lfs\n');
    await run(push, { transfer });
    expect(operations).toHaveLength(2);
  });
  it('L08 AC 42, L20 AC 44: global LFS clean filter stages a pointer; upload before ref dispatch, fail closed without LFS', async () => {
    const { run, state, operations, commit, root, cwd } = await network(format);
    await writeFile(join(root, '.gitconfig'), '[filter "lfs"]\nclean = "sed s/payload/pointer/"\n');
    await commit('.gitattributes', '*.dat filter=lfs\n');
    await commit('file.dat', 'payload\n');
    expect((await run(['show', 'HEAD:file.dat'])).stdout.toString()).toBe('pointer\n');
    expect((await run(['status', '--porcelain'])).stdout.toString()).toBe('');
    await run(push, { transfer });
    expect(operations.map(([, args]) => (args.includes('lfs') ? 'lfs' : 'push'))).toEqual([
      'lfs',
      'push',
    ]);
    expect(operations[0]?.[1].slice(-5)).toEqual([
      'lfs',
      'push',
      '--',
      'origin',
      'refs/heads/main',
    ]);
    state.missing = true;
    await expect(run(push, { transfer })).rejects.toMatchObject({ code: 'git.lfs_missing' });
    expect(operations.length).toBe(3);
    await writeFile(join(cwd, '.lfsconfig'), '[lfs]\nurl=https://other.invalid/repo\n');
    await expect(run(push, { transfer })).rejects.toMatchObject({ code: 'git.url_refused' });
    expect(operations.length).toBe(3);
  });
});
it('L20 AC 7, 23, 45: credential protocol binds exact host, port and repository throughout two requests', () => {
  for (const u of [new URL(url), new URL('https://forge.invalid/org/repo.git')]) {
    const request = 'protocol=https\nhost=' + u.host + '\npath=org/repo.git\n';
    expect(matchesGitCredential(request, u)).toBe(true);
    expect(matchesGitCredential(request + 'username=fixture\n', u)).toBe(true);
    for (const bad of [
      request.replace(u.host, u.port ? u.hostname : u.hostname + ':8443'),
      request.replace('repo', 'other'),
      request + 'host=other.invalid\n',
      request.replace('https', 'http'),
      request.replace(u.host, u.host + '@evil.invalid'),
    ])
      expect(matchesGitCredential(bad, u)).toBe(false);
  }
});
