import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DEV_ORIGIN, DEFAULT_LISTEN, loadCoreConfig, loadHostArgs } from './config';
import { dataDirLayout, defaultHeadlessDataDir } from './paths';

const linux = { platform: 'linux' as const, home: '/home/u', env: {} };

describe('core config', () => {
  it('uses --data-dir, then KODA_DATA_DIR, then the headless default', () => {
    expect(
      loadCoreConfig(['--data-dir', '/a'], { ...linux, env: { KODA_DATA_DIR: '/b' } }).dataDir,
    ).toBe('/a');
    expect(loadCoreConfig([], { ...linux, env: { KODA_DATA_DIR: '/b' } }).dataDir).toBe('/b');
    expect(loadCoreConfig([], linux)).toMatchObject({
      flavour: 'headless',
      dataDir: join('/home/u', '.local', 'share', 'koda-core'),
      coreEpoch: 1,
      safeMode: false,
      logLevel: 'info',
    });
  });

  it('parses the desktop arguments main passes', () => {
    const config = loadCoreConfig(
      ['--flavour', 'desktop', '--data-dir', '/d', '--core-epoch', '3', '--app-version', '1.2.3'],
      linux,
    );
    expect(config).toMatchObject({ flavour: 'desktop', coreEpoch: 3, appVersion: '1.2.3' });
  });

  it('rejects bad input with core.invalid_config', () => {
    expect(() => loadCoreConfig(['--bogus'], linux)).toThrow(
      expect.objectContaining({ code: 'core.invalid_config' }),
    );
    // Epochs start at 1: headless Cores report 1, main's first start passes 1 (L01 §3.1).
    expect(() => loadCoreConfig(['--core-epoch', '0'], linux)).toThrow(
      expect.objectContaining({ code: 'core.invalid_config' }),
    );
    expect(() => loadCoreConfig(['--core-epoch', '-1'], linux)).toThrow(
      expect.objectContaining({ code: 'core.invalid_config' }),
    );
    expect(() => loadCoreConfig(['--flavour', 'desktop'], linux)).toThrow(
      expect.objectContaining({ code: 'core.invalid_config' }),
    );
  });
});

describe('paths', () => {
  it('follows the per-OS headless defaults (L02 §5.1)', () => {
    expect(defaultHeadlessDataDir({ platform: 'darwin', home: '/Users/u', env: {} })).toBe(
      join('/Users/u', 'Library', 'Application Support', 'koda-core'),
    );
    expect(defaultHeadlessDataDir({ ...linux, env: { XDG_DATA_HOME: '/x' } })).toBe(
      join('/x', 'koda-core'),
    );
    expect(dataDirLayout('/d').db).toBe(join('/d', 'koda.db'));
  });

  it('reads the build id from --build-id or KODA_BUILD_ID, and the safe-mode reason', () => {
    expect(loadCoreConfig(['--build-id', 'abc123+7'], linux).buildId).toBe('abc123+7');
    expect(loadCoreConfig([], { ...linux, env: { KODA_BUILD_ID: 'env.1' } }).buildId).toBe('env.1');
    expect(loadCoreConfig([], linux).buildId).toBeUndefined();
    expect(() => loadCoreConfig(['--build-id', 'bad id'], linux)).toThrow(/build/);
    expect(
      loadCoreConfig(['--safe-mode', '--safe-mode-reason', 'crash-loop'], linux),
    ).toMatchObject({ safeMode: true, safeModeReason: 'crash-loop' });
    expect(() => loadCoreConfig(['--safe-mode-reason', 'bored'], linux)).toThrow();
  });

  it('L01 §5.13: only headless serve with dev attach can request a loopback port from the OS', () => {
    const listen = ['--listen', '127.0.0.1:0'];
    expect(loadHostArgs(['serve', '--dev-attach', ...listen], linux).serve.listen).toEqual({
      host: '127.0.0.1',
      port: 0,
    });
    for (const argv of [
      ['serve', ...listen],
      ['--dev-attach', ...listen],
      ['serve', '--flavour', 'desktop', '--data-dir', '/d', '--dev-attach', ...listen],
      ['serve', '--dev-attach', '--listen', '0.0.0.0:0'],
      ['serve', '--dev-attach', '--listen', '127.0.0.1:65536'],
    ]) {
      expect(() => loadHostArgs(argv, linux)).toThrow();
    }
  });

  describe('the Core of a host (L24b §2.6, §5.13)', () => {
    const space = '/home/ada/.koda/n/01J00000000000000000000H0T';
    const there = ['serve', '--data-dir', `${space}/data`];
    const socket = ['--socket', `${space}/run/core.sock`];

    it('knows its namespace from its data folder', () => {
      const { config, serve } = loadHostArgs([...there, ...socket, '--detach'], linux);
      expect(config.hostNamespace).toBe('01J00000000000000000000H0T');
      expect(serve.link).toEqual({ socket: socket[1], loopback: false, detach: true });
      expect(loadHostArgs([...there, ...socket, '--loopback'], linux).serve.link).toMatchObject({
        loopback: true,
        detach: false,
      });
      expect(loadHostArgs(there, linux).config.hostNamespace).toBeUndefined();
      expect(loadHostArgs(there, linux).serve.link).toBeUndefined();
    });

    it.each([
      ['a socket of another folder', [...there, '--socket', '/tmp/core.sock']],
      ['a socket without a data folder of a host', ['serve', '--data-dir', '/d/data', ...socket]],
      ['a relative data folder', ['serve', '--data-dir', 'n/data', ...socket]],
      ['--detach alone', [...there, '--detach']],
      ['--loopback alone', [...there, '--loopback']],
    ])('refuses %s', (_, argv) => {
      expect(() => loadHostArgs(argv, linux)).toThrow('core.invalid_config');
    });
  });

  it('parses the host command and the serve options', () => {
    expect(loadHostArgs([], linux)).toMatchObject({
      command: 'info',
      serve: {
        listen: DEFAULT_LISTEN,
        devAttach: false,
        iKnow: false,
        devOrigin: DEFAULT_DEV_ORIGIN,
      },
    });
    const args = loadHostArgs(
      [
        'serve',
        '--dev-attach',
        '--i-know',
        '--listen',
        '[::1]:9000',
        '--dev-origin',
        'http://localhost:5174',
      ],
      linux,
    );
    expect(args).toMatchObject({
      command: 'serve',
      serve: {
        listen: { host: '::1', port: 9000 },
        devAttach: true,
        iKnow: true,
        devOrigin: 'http://localhost:5174',
      },
    });
    expect(loadHostArgs(['version'], linux).command).toBe('version');
    expect(loadHostArgs(['vault', 'init'], linux)).toMatchObject({
      command: 'vault',
      positionals: ['vault', 'init'],
    });
    for (const bad of [
      ['nope'],
      ['serve', 'extra'],
      ['vault', 'init', 'extra'],
      ['--listen', '127.0.0.1:0'],
      ['--listen', 'nohost'],
      ['--dev-origin', 'http://localhost:5173/path'],
    ]) {
      expect(() => loadHostArgs(bad, linux), bad.join(' ')).toThrow();
    }
  });
});
