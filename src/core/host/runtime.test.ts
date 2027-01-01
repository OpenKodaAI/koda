import { resolveRuntimeHelper } from './runtime-helper';
import { join } from 'node:path';
import { mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createLogger,
  FakeClock,
  KodaError,
  loadHostArgs,
  onTimerError,
  realClock,
} from '../kernel';
import { tempDir } from '../kernel/testing';
import { InjectedFault } from '../kernel/faults';
import {
  accountName,
  dailyFileSink,
  networkFromEnv,
  productionPorts,
  systemUser,
  testCodeFixture,
} from './runtime';

it('L29 §5.6: starts for a user number that the system has no account for', () => {
  const unknown = () => {
    throw new Error('uv_os_get_passwd returned ENOENT');
  };
  expect(accountName(unknown)).toBe('');
  expect(accountName(() => ({ username: 'ana' }))).toBe('ana');
});

it('L02 §5.1: works in the real folder when home or the data directory is behind a link', ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const disk = join(realpathSync.native(dir.path), 'disk');
  mkdirSync(disk);
  const link = join(dir.path, 'home');
  symlinkSync(disk, link, 'junction');
  expect(systemUser(link).homeDir).toBe(disk);
  // A folder that is made only later.
  const { config } = productionPorts(['--data-dir', join(link, 'Koda', 'data')], undefined, {});
  expect(config.dataDir).toBe(join(disk, 'Koda', 'data'));
  expect(readdirSync(join(disk, 'Koda', 'data'))).toContain('logs');
});

it('R5767: what a timer throws goes to the log, and the process goes on', async ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  productionPorts(['--data-dir', dir.path], undefined, {});
  onTestFinished(() => onTimerError(() => undefined));
  realClock.setTimer(0, () => {
    throw new KodaError('storage.disk_full');
  });
  await new Promise<void>((resolve) => realClock.setTimer(20, resolve));
  const logs = join(dir.path, 'logs');
  const text = readdirSync(logs).map((name) => readFileSync(join(logs, name), 'utf8'));
  expect(text.join('')).toMatch(/timer callback failed.*storage\.disk_full/);
});

it.each(['desktop', 'headless'] as const)(
  'L05 §5.3 exposes a bounded CLI host to %s without importing ambient credentials',
  (flavour) => {
    const dir = tempDir();
    try {
      const config = {
        flavour,
        dataDir: dir.path,
        coreEpoch: 1,
        appVersion: '1',
        safeMode: false,
        logLevel: 'debug',
      } as const;
      const source = { PATH: dir.path, PRIVATE_OVERRIDE: 'fixture', KODA_FAULTS: '' };
      const { ports } = productionPorts([], config, { ...source });
      expect(ports.runtimeHost?.env.PATH).toBe(dir.path);
      expect(ports.runtimeHost?.env).not.toHaveProperty('PRIVATE_OVERRIDE');
      expect(ports.runtimeHost?.env).not.toHaveProperty('KODA_FAULTS');
      expect(ports.runtimeHost?.discovery).toBe('system');
      expect(ports.runtimeHost?.helper).toBe(resolveRuntimeHelper);
      expect(
        productionPorts([], config, { ...source, KODA_TEST_HOOKS: '1' }).ports.runtimeHost,
      ).toBeUndefined();
    } finally {
      dir.cleanup();
    }
  },
);

describe('daily log file (L01 §2)', () => {
  it('writes each line to the file of its own day, so a Core running past midnight rolls over', () => {
    const dir = tempDir();
    try {
      const clock = new FakeClock(Date.UTC(2026, 0, 1, 23, 59, 59));
      const log = createLogger({ clock, sinks: [dailyFileSink(dir.path)] });
      log.info('before midnight');
      clock.advance(2_000);
      log.info('after midnight');
      expect(readdirSync(dir.path).sort()).toEqual([
        'core-2026-01-01.jsonl',
        'core-2026-01-02.jsonl',
      ]);
      const next = readFileSync(`${dir.path}/core-2026-01-02.jsonl`, 'utf8');
      expect(JSON.parse(next)).toMatchObject({ msg: 'after midnight' });
    } finally {
      dir.cleanup();
    }
  });
});

it('L28 AC 12: the contract fixture requires opted-in headless dev attach', ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const home = join(dir.path, 'home');
  const env = { KODA_TEST_HOOKS: '1', KODA_TEST_CODE_PICKER: '1' };
  const args = loadHostArgs(['serve', '--data-dir', join(dir.path, 'data'), '--dev-attach'], {
    platform: process.platform,
    home: dir.path,
    env,
  });
  expect(
    testCodeFixture(args, { ...env, PATH: dir.path, PRIVATE_OVERRIDE: 'excluded' }, home),
  ).toEqual({
    testCodeHome: home,
    runtimeHost: { discovery: 'path', env: { HOME: home, USERPROFILE: home, PATH: '' } },
  });
  expect(testCodeFixture(args, env, dir.path)).toEqual({});
  for (const name of Object.keys(env))
    expect(testCodeFixture(args, { ...env, [name]: '0' }, home)).toEqual({});
  expect(testCodeFixture({ ...args, command: 'info' }, env, home)).toEqual({});
  expect(
    testCodeFixture({ ...args, serve: { ...args.serve, devAttach: false } }, env, home),
  ).toEqual({});
  expect(
    testCodeFixture({ ...args, config: { ...args.config, flavour: 'desktop' } }, env, home),
  ).toEqual({});
});
describe('network settings from the environment', () => {
  it('reads the proxy in either case and the test base only in test builds', () => {
    const env = {
      https_proxy: 'http://proxy.local:3128',
      NO_PROXY: 'internal.example',
      KODA_TEST_PROVIDER_BASE: 'http://127.0.0.1:4010',
    };
    expect(networkFromEnv(env, true)).toEqual({
      proxy: { httpsProxy: 'http://proxy.local:3128', noProxy: 'internal.example' },
      testProviderBase: 'http://127.0.0.1:4010',
    });
    expect(networkFromEnv(env, false)).toEqual({
      proxy: { httpsProxy: 'http://proxy.local:3128', noProxy: 'internal.example' },
    });
    expect(networkFromEnv({ HTTPS_PROXY: '' }, true)).toEqual({
      proxy: { httpsProxy: undefined, noProxy: undefined },
    });
  });
});

describe('L03 AC 53: inherited environment of library helpers', () => {
  it.each(['desktop', 'headless'] as const)(
    'consumes %s boot settings before the first helper inherits them',
    (flavour) => {
      const dir = tempDir();
      try {
        const env = {
          PATH: '/fixture',
          HTTPS_PROXY: 'http://user:fixture@proxy.example:3128',
          LC_MESSAGES: 'C',
          LC_PARENT_SECRET: 'fixture',
          KODA_TEST_PROVIDER_BASE: 'http://127.0.0.1:9',
          KODA_FAULTS: 'tool.afterStarted:throw',
          CFFIXED_USER_HOME: '/fixture/home',
          XAUTHORITY: '/fixture/auth',
        };
        Object.defineProperty(env, 'PRIVATE_OVERRIDE', {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error('unlisted variable read');
          },
        });
        const { ports } = productionPorts(
          [],
          {
            flavour,
            dataDir: dir.path,
            coreEpoch: 1,
            appVersion: '1',
            safeMode: false,
            logLevel: 'debug',
          },
          env,
        );
        expect(ports.network?.proxy?.httpsProxy === 'http://user:fixture@proxy.example:3128').toBe(
          true,
        );
        expect(ports.network?.testProviderBase).toBe('http://127.0.0.1:9');
        // R4499: kept for the headed browser only, and gone from what a helper inherits.
        expect(ports.xAuthority).toBe(process.platform === 'linux' ? '/fixture/auth' : undefined);
        expect(Object.keys(env).sort()).toEqual(['HTTPS_PROXY', 'LC_MESSAGES', 'PATH']);
        expect(env.HTTPS_PROXY === 'http://proxy.example:3128').toBe(true);
        expect(() => ports.faults?.hit('tool.afterStarted')).toThrow(InjectedFault);
      } finally {
        dir.cleanup();
      }
    },
  );
});
