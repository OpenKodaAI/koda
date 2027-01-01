import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import {
  CONSUMER_ENV,
  buildChildEnv,
  gitEnv,
  isListedEnvName,
  type EnvConsumer,
} from './child-env';
import { createRedactor } from './redactor';

const CORE = join(__dirname, '..');

/** Every `.ts` file of `src/core` that is not a test. */
function coreSources(dir = CORE): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return coreSources(path);
    return name.endsWith('.ts') && !/\.(?:test|ssh|ssh-win)\.ts$/.test(name) ? [path] : [];
  });
}

/** The body of each `<key>: { … }` object literal in `source` (brace-balanced). */
function objectBodies(source: string, key: RegExp): string[] {
  const bodies: string[] = [];
  for (const match of source.matchAll(key)) {
    let depth = 0;
    const start = (match.index ?? 0) + match[0].length - 1;
    for (let i = start; i < source.length; i++) {
      if (source[i] === '{') depth++;
      if (source[i] === '}' && --depth === 0) {
        bodies.push(source.slice(start + 1, i));
        break;
      }
    }
  }
  return bodies;
}

/**
 * The §5.5 static test: names a spawn in `source` sets — keys of `set: {…}` (buildChildEnv),
 * `env: {…}` (spawn options) and of `gitEnv` — that are in neither the base groups nor the row.
 */
function unlistedNames(source: string): string[] {
  const bodies = [
    ...objectBodies(source, /\bset:\s*\{/g),
    ...objectBodies(source, /\benv:\s*\{/g),
    ...objectBodies(source, /function gitEnv\([^)]*\)[^{]*\{[^{]*\{/g),
  ];
  const names = bodies.flatMap((body) =>
    [...body.matchAll(/(?:^|[\s,{])'?([A-Z_][A-Z0-9_]*)'?\s*:/g)].map((m) => m[1] ?? ''),
  );
  const rowNames = new Set<string>(Object.values(CONSUMER_ENV).flat());
  return names.filter((name) => !isListedEnvName(name) && !rowNames.has(name));
}

const CORE_ENV = {
  PATH: '/usr/bin',
  HOME: '/home/ada',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'C',
  AWS_SECRET_ACCESS_KEY: 'aws-secret-value-1234567890',
  GITHUB_TOKEN: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
  HTTPS_PROXY: 'http://u:proxy-pass-123@proxy:8080',
  NODE_OPTIONS: '--inspect',
  ELECTRON_RUN_AS_NODE: '1',
  KODA_DATA_DIR: '/data',
};

describe('child environment (L03 §5.5)', () => {
  it('L03 AC 10: an agent shell gets none of the secrets, the proxy without userinfo and TMPDIR = the run temp dir', () => {
    const redactor = createRedactor();
    const env = buildChildEnv({
      consumer: 'agent-shell',
      source: CORE_ENV,
      platform: 'linux',
      set: { TMPDIR: '/data/tmp/run_1', TERM: 'xterm-256color', KODA_RUN: 'run_1' },
      redactor,
    });
    const dump = Object.entries(env)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    expect(dump).not.toContain('AWS_SECRET_ACCESS_KEY');
    expect(dump).not.toContain('GITHUB_TOKEN');
    expect(dump).not.toContain('SSH_AUTH_SOCK');
    expect(env.HTTPS_PROXY).toBe('http://proxy:8080');
    expect(env.TMPDIR).toBe('/data/tmp/run_1');
    expect(env.KODA_RUN).toBe('run_1');
    for (const name of ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'KODA_DATA_DIR']) {
      expect(env[name]).toBeUndefined();
    }
    expect(env.LC_ALL).toBe('C');
    // The removed userinfo is primed into the redactor (core#16).
    expect(redactor.redact('auth u:proxy-pass-123 failed').text).toContain('[secret:proxy]');
  });

  it('refuses a user-declared variable with a secret-like name (env.secret_name)', () => {
    let error: unknown;
    try {
      buildChildEnv({
        consumer: 'agent-shell',
        source: {},
        platform: 'linux',
        userVars: { MY_API_TOKEN: 'x' },
      });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(KodaError);
    expect((error as KodaError).code).toBe('env.secret_name');
  });

  it('a user variable never replaces a value Koda sets for the consumer (adv-m3 guardrails #3)', () => {
    const env = buildChildEnv({
      consumer: 'agent-shell',
      source: {},
      platform: 'linux',
      set: { TMPDIR: '/run/tmp', KODA_RUN: 'run_1', PAGER: 'cat' },
      userVars: { TMPDIR: '/elsewhere', KODA_RUN: 'run_2', PAGER: 'sh -c x', FOO: 'bar' },
    });
    expect(env).toMatchObject({ TMPDIR: '/run/tmp', KODA_RUN: 'run_1', PAGER: 'cat', FOO: 'bar' });
  });

  it('R4971: a variable of the shell never changes which program runs', () => {
    const bad = ['PATH', 'LD_PRELOAD', 'NODE_OPTIONS', 'KODA_HOME', 'BASH_ENV', 'GIT_SSH_COMMAND'];
    const vars = Object.fromEntries(
      [...bad, 'GIT_COMMITTER_NAME', 'STAGE'].map((n) => [n, 'mine']),
    );
    const made = (more: object) =>
      buildChildEnv({
        ...{ consumer: 'agent-shell', source: { PATH: '/usr/bin' }, platform: 'linux', ...more },
      });
    const left = { PATH: '/usr/bin', GIT_COMMITTER_NAME: 'mine', STAGE: 'mine' };
    expect(made({ userVars: vars })).toEqual(left);
    expect(made({ serverEnv: vars })).toEqual(left);
  });

  it('L03 AC 53: a spawn setting a name outside its row fails', () => {
    expect(() =>
      buildChildEnv({
        consumer: 'mcp-stdio',
        source: {},
        platform: 'linux',
        set: { SSH_AUTH_SOCK: '/tmp/s' },
      }),
    ).toThrow(KodaError);
  });

  it.each(['agent-cli', 'sign-in-terminal'] as const)(
    'L03 AC 53: %s can select a private login home without admitting environment credentials',
    (consumer) => {
      const dir = '/koda/runtimes/acp/crd_one';
      const set = {
        HOME: dir,
        XDG_CONFIG_HOME: dir,
        XDG_DATA_HOME: dir,
        XDG_CACHE_HOME: dir,
        XDG_STATE_HOME: dir,
      };
      const source = {
        HOME: '/user',
        SESSION_TOKEN: 'untrusted',
        NODE_OPTIONS: 'untrusted',
        KODA_RUN: 'untrusted',
      };
      const linux = { source, platform: 'linux', consumer };
      expect(buildChildEnv({ ...linux, set })).toEqual(set);
      const windows = {
        ...set,
        USERPROFILE: dir,
        APPDATA: dir,
        LOCALAPPDATA: dir,
        COPILOT_HOME: dir,
      };
      expect(buildChildEnv({ ...linux, platform: 'win32', set: windows })).toEqual(windows);
      for (const name of [
        'SESSION_TOKEN',
        'UNKNOWN',
        'ELECTRON_RUN_AS_NODE',
        'KODA_RUN',
        'APPDATA',
      ]) {
        expect(() => buildChildEnv({ ...linux, set: { [name]: dir } })).toThrow(KodaError);
      }
      expect(() => buildChildEnv({ ...linux, consumer: 'user-terminal', set })).toThrow(KodaError);
      expect(buildChildEnv({ ...linux, consumer: 'user-terminal' })).toEqual({ HOME: source.HOME });
    },
  );

  it('L03 AC 53 never inherits a Copilot handshake or supplies it to an ordinary terminal', () => {
    const source = { COPILOT_CONNECTION_TOKEN: 'unrelated' };
    for (const consumer of [
      'agent-cli',
      'sign-in-terminal',
      'user-terminal',
      'mcp-stdio',
    ] as const) {
      const options = { source, platform: 'linux', consumer };
      expect(buildChildEnv(options)).toEqual({});
      expect(() => buildChildEnv({ ...options, set: source })).toThrow();
    }
  });
  it('admits Git source restrictions only from the Git consumer', () => {
    const restricted = {
      GIT_ALLOW_PROTOCOL: 'https',
      GIT_CONFIG_GLOBAL: '/private/empty',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_CEILING_DIRECTORIES: '/private',
    };
    const base = { source: { GIT_ALLOW_PROTOCOL: 'ssh' }, platform: 'linux' };
    expect(buildChildEnv({ ...base, consumer: 'git', set: restricted })).toEqual(restricted);
    expect(buildChildEnv({ ...base, consumer: 'agent-shell' })).toEqual({});
    expect(() => buildChildEnv({ ...base, consumer: 'agent-shell', set: restricted })).toThrow(
      KodaError,
    );
  });

  it('L03 AC 53: git calls have GIT_ASKPASS, SSH_ASKPASS and GIT_PROXY_COMMAND present and empty', () => {
    const env = buildChildEnv({
      consumer: 'git',
      source: CORE_ENV,
      platform: 'linux',
      set: { ...gitEnv(true), SSH_AUTH_SOCK: CORE_ENV.SSH_AUTH_SOCK },
    });
    expect(env.GIT_ASKPASS).toBe('');
    expect(env.SSH_ASKPASS).toBe('');
    expect(env.GIT_PROXY_COMMAND).toBe('');
    expect(env.GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes');
    expect(env.SSH_AUTH_SOCK).toBe('/tmp/ssh-agent.sock');
    expect('GIT_SSH_COMMAND' in gitEnv(false)).toBe(false);
  });

  it('L03 AC 53: a browser driver spawn has PLAYWRIGHT_BROWSERS_PATH', () => {
    const env = buildChildEnv({
      consumer: 'browser-driver',
      source: CORE_ENV,
      platform: 'linux',
      set: { PLAYWRIGHT_BROWSERS_PATH: '/data/ms-playwright' },
    });
    expect(env.PLAYWRIGHT_BROWSERS_PATH).toBe('/data/ms-playwright');
  });

  it('L03 AC 53: the static test passes for src/core and fails for an unlisted name in a fixture spawn', () => {
    const offenders = coreSources().flatMap((file) =>
      unlistedNames(readFileSync(file, 'utf8')).map((name) => `${relative(CORE, file)}: ${name}`),
    );
    expect(offenders).toEqual([]);
    const fixture = `buildChildEnv({ consumer: 'git', source, platform, set: { GIT_EDITOR: ':', AWS_PROFILE: 'x' } });`;
    expect(unlistedNames(fixture)).toEqual(['AWS_PROFILE']);
    // Every consumer row only names variables a spawn may set.
    for (const consumer of Object.keys(CONSUMER_ENV) as EnvConsumer[]) {
      expect(CONSUMER_ENV[consumer].length).toBeGreaterThan(0);
    }
  });
});

it.each(['http://user:p@ss@proxy:8080', ' user:fixture@proxy:8080 '])(
  'L03 AC 53: only the proxy endpoint survives ambiguous userinfo (%#)',
  (proxy) => {
    const env = buildChildEnv({
      consumer: 'agent-shell',
      platform: 'linux',
      source: { HTTPS_PROXY: proxy, LC_KEY: 'fixture' },
    });
    expect(env.HTTPS_PROXY?.endsWith('proxy:8080')).toBe(true);
    expect(env.HTTPS_PROXY?.includes('@')).toBe(false);
    expect('LC_KEY' in env).toBe(false);
  },
);
