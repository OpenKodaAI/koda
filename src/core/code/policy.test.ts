import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../kernel/testing';
import { authorized, gitEnvironment, hardened, httpsRepository, validateRef } from './policy';

const location = 'https://forge.invalid/org/repo.git';
const url = new URL(location);
const route = { host: 'forge.invalid', port: 443, address: '8.8.8.8' };

describe('L13 AC 19: repository transport and revision inputs', () => {
  it.each([
    '-x',
    '--upload-pack=x',
    '..',
    'bad..ref',
    '.hidden',
    'bad.lock/next',
    'a/.b',
    'end.',
    '/a',
    'a/',
    'a//b',
    'a\\b',
    'a^',
    'a@{x}',
    '@',
    'space x',
    'ref\n',
    'a:b',
    '?',
    'a~1',
    'a*',
    'x[0]',
  ])('rejects invalid ref %j before running Git', (ref) => {
    expect(() => validateRef(ref)).toThrow(expect.objectContaining({ code: 'git.invalid_ref' }));
  });
  it.each(['HEAD', 'refs/heads/team/topic', 'tag-1.4', 'v+01', 'a'.repeat(40), 'b'.repeat(64)])(
    'accepts %s',
    (ref) => {
      expect(() => validateRef(ref)).not.toThrow();
    },
  );
  it.each([
    'ext::bad',
    'file:///tmp/repo',
    'ssh://forge.invalid/x',
    'git@forge.invalid:x',
    'https://-forge.invalid/x',
    'https://+forge.invalid/x',
    'https://*.invalid/x',
    'https://forge,other.invalid/x',
    'https://forge.invalid:0/repo',
    'https://forge..invalid/x',
    'https://forge.invalid/-x',
    'https://user@forge.invalid/x',
    'https://forge.invalid/x?q=param',
    'https://forge.invalid/%2e%2e/x',
    'https://forge.invalid/a%00b',
    'https://forge.invalid/a%3Ab',
    'https://forge.invalid/a\\b',
    'https://forge.invalid/#x',
    'https://forge.invalid/',
  ])('rejects unsafe address %j', (input) => {
    expect(() => httpsRepository(input)).toThrow(
      expect.objectContaining({ code: 'knowledge.repo_scheme' }),
    );
  });
  it('refuses an unpinned or non-global address, a changed authority and an account without a grant', async () => {
    for (const patch of [
      { host: 'other.invalid' },
      { port: 8443 },
      { address: '10.0.0.1' },
      { address: '127.0.0.1' },
      { address: '::1' },
      { address: '8.8.8.8,127.0.0.1' },
    ]) {
      await expect(authorized(url, undefined, { ...route, ...patch })).rejects.toMatchObject({
        code: 'net.ssrf_blocked',
      });
    }
    await expect(authorized(url, 'account-a', route)).rejects.toMatchObject({
      code: 'integrations.account_expired',
    });
    await expect(authorized(url, undefined, route)).resolves.toContain(
      'http.curloptResolve=forge.invalid:443:8.8.8.8',
    );
  });
  it('rejects an invalid account id even when a helper claims it', async () => {
    await expect(
      authorized(url, 'forged', {
        ...route,
        credential: { accountId: 'forged', helperPath: process.execPath, dispose() {} },
      }),
    ).rejects.toMatchObject({ code: 'integrations.account_expired' });
  });
  it('uses system binaries but no inherited repository, credentials, proxy or user profile', () => {
    const dir = tempDir();
    try {
      const inherited = {
        HOME: '/parent',
        XDG_CONFIG_HOME: '/other',
        PATH: '/bin',
        GIT_CONFIG_GLOBAL: 'parent',
        GIT_EXTERNAL_DIFF: 'parent',
        KODA_PARENT_CANARY: 'parent',
        HTTPS_PROXY: 'http://proxy.invalid',
      };
      for (const platform of ['linux', 'win32', 'darwin'] as const) {
        const env = gitEnvironment(inherited, platform, dir.path, false);
        expect(env).toMatchObject({
          HOME: dir.path,
          PATH: '/bin',
          LC_ALL: 'C',
          GIT_ALLOW_PROTOCOL: '',
          GIT_NO_LAZY_FETCH: '1',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_ASKPASS: '',
          GIT_CONFIG_GLOBAL: join(dir.path, 'empty'),
        });
        for (const name of [
          'KODA_PARENT_CANARY',
          'HTTPS_PROXY',
          'GIT_EXTERNAL_DIFF',
          'SSH_AUTH_SOCK',
        ])
          expect(env).not.toHaveProperty(name);
        expect(gitEnvironment(inherited, platform, dir.path, true).GIT_ALLOW_PROTOCOL).toBe(
          'https',
        );
      }
      expect(hardened(dir.path)).toEqual(
        expect.arrayContaining([
          'core.longpaths=true',
          'credential.helper=',
          'core.fsmonitor=false',
          'protocol.ext.allow=never',
          'protocol.file.allow=never',
          'core.askPass=',
          'http.followRedirects=false',
          'http.sslVerify=true',
          'http.proxy=',
          'commit.gpgSign=false',
          'gc.auto=0',
        ]),
      );
    } finally {
      dir.cleanup();
    }
  });
});
