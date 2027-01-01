import type { ExecFileOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { ForkOptions } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktopCoreEnvironment } from './child-env';
import { CoreSupervisor } from './core-supervisor';
import { electronHost } from './electron-host';
import { recordingUi } from './fake-core.test-support';
import { psProbe } from './process-identity';
import { mainStrings } from './strings';

const launch = vi.hoisted(() => ({
  fork: vi.fn<(entry: string, argv: string[], options: ForkOptions) => EventEmitter>(),
  execFile:
    vi.fn<
      (
        file: string,
        args: string[],
        options: ExecFileOptions,
        reply: (error: null, out: string) => void,
      ) => void
    >(),
}));
vi.mock('electron', () => ({ utilityProcess: { fork: launch.fork }, powerSaveBlocker: {} }));
vi.mock('node:child_process', () => ({ execFile: launch.execFile }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

const UNLISTED = {
  KODA_PARENT_CANARY: 'parent',
  KODA_TEST_OTHER: 'parent',
  KODA_AGENT: 'parent',
  KODA_RUN: 'parent',
  KODA_REQUIRE_SANDBOX: 'parent',
  KODA_DATA_DIR: 'parent-dir',
  KODA_BUILD_ID: 'parent-build',
  NODE_OPTIONS: 'parent',
  NODE_PATH: 'parent',
  LD_PRELOAD: 'parent',
  DYLD_INSERT_LIBRARIES: 'parent',
  ELECTRON_RUN_AS_NODE: 'parent',
  SSH_AUTH_SOCK: 'parent',
  LC_PARENT_CANARY: 'parent',
  API_TOKEN: 'parent',
  Unexpected: 'parent',
};

const FIXTURES = { KODA_TEST_PROVIDER_BASE: 'http://localhost:12345', KODA_FAULTS: 'test' };

// Only synthetic values may reach a mock or a failed assertion.
function withParent<T>(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, start: () => T): T {
  vi.stubGlobal(
    'process',
    Object.create(process, { env: { value: env }, platform: { value: platform } }),
  );
  try {
    return start();
  } finally {
    vi.unstubAllGlobals();
  }
}

function boot(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  vi.useFakeTimers();
  launch.fork.mockReturnValue(new EventEmitter());
  const supervisor = new CoreSupervisor({
    dataDir: 'desktop-dir',
    appVersion: 'test',
    buildId: 'desktop-build',
    host: electronHost(),
    strings: mainStrings('en'),
    ui: recordingUi().ui,
    log: vi.fn(),
  });
  withParent(platform, env, () => supervisor.start());
  expect(launch.fork).toHaveBeenCalledTimes(1);
  const call = launch.fork.mock.lastCall;
  expect(call?.[1]).toContain('desktop-dir');
  expect(call?.[1]).toContain('desktop-build');
  return call?.[2].env;
}

describe('L03 §5.5: desktop process environments', () => {
  it('excludes every test control in the release policy on each platform', () => {
    const source = {
      ...UNLISTED,
      ...FIXTURES,
      CFFIXED_USER_HOME: '/temporary/home',
      PATH: '/usr/bin',
    };
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(desktopCoreEnvironment(source, platform, false)).toStrictEqual({ PATH: '/usr/bin' });
    }
  });

  it('R5779: only on Windows the Core learns by name where the crash handler is', () => {
    const source = { PATH: '/usr/bin', CHROME_CRASHPAD_PIPE_NAME: '\\\\.\\pipe\\crashpad_1' };
    expect(desktopCoreEnvironment(source, 'win32', false)).toStrictEqual(source);
    for (const platform of ['darwin', 'linux'] as const)
      expect(desktopCoreEnvironment(source, platform, false)).toStrictEqual({ PATH: '/usr/bin' });
  });

  it.each([false, true])(
    'R4499, R4594: the Core on Linux gets the X authority file and the kind of session, and no other system does (%s)',
    (testHooks) => {
      const source = {
        PATH: '/usr/bin',
        XAUTHORITY: '/run/user/1000/gdm/Xauthority',
        XDG_SESSION_TYPE: 'wayland',
      };
      expect(desktopCoreEnvironment(source, 'linux', testHooks)).toStrictEqual(source);
      for (const platform of ['darwin', 'win32'] as const)
        expect(desktopCoreEnvironment(source, platform, testHooks)).toStrictEqual({
          PATH: '/usr/bin',
        });
    },
  );

  it('starts the Core with explicit Linux paths, locale, proxy settings and test hooks', () => {
    const allowed = {
      PATH: '/sandbox/bin:/usr/bin',
      HOME: '/home/test',
      LANG: 'pt_BR.UTF-8',
      LC_ALL: 'C',
      LC_TIME: 'en_GB.UTF-8',
      SHELL: '/bin/zsh',
      TMPDIR: '/test/tmp',
      TZ: 'UTC',
      XDG_CONFIG_HOME: '/home/test/config',
      XDG_DATA_HOME: '/home/test/data',
      XDG_RUNTIME_DIR: '/run/test',
      XDG_CACHE_HOME: '/home/test/cache',
      DISPLAY: ':5',
      XAUTHORITY: '/home/test/.Xauthority',
      WAYLAND_DISPLAY: 'wayland-1',
      HTTPS_PROXY: 'http://synthetic@proxy.invalid:8080',
      http_proxy: 'http://proxy.invalid:8081',
      https_proxy: 'http://alias.invalid:8082',
      no_proxy: 'localhost',
    };
    const env = boot('linux', {
      ...UNLISTED,
      ...allowed,
      ...FIXTURES,
      Home: 'ignored',
      APPDATA: 'wrong-os',
      CFFIXED_USER_HOME: 'wrong-os',
    });
    expect(env).toStrictEqual({ ...allowed, ...FIXTURES });
  });

  it('keeps macOS text encoding and temp paths without cross-platform or inherited values', () => {
    const allowed = {
      __CF_USER_TEXT_ENCODING: 'mac',
      CFFIXED_USER_HOME: '/temporary/home',
      TMPDIR: '/private/tmp/test',
      PATH: '/opt/homebrew/bin',
    };
    const source = Object.assign(Object.create({ HOME: 'inherited' }) as NodeJS.ProcessEnv, {
      ...UNLISTED,
      ...allowed,
      LANG: undefined,
      XDG_RUNTIME_DIR: 'wrong-os',
      XAUTHORITY: 'wrong-os',
      SystemRoot: 'wrong-os',
    });
    expect(boot('darwin', source)).toStrictEqual(allowed);
  });

  it('does not read an unrelated variable or derive names from the parent', () => {
    const env = Object.defineProperty({ PATH: '/bin' }, 'UNRELATED', {
      enumerable: true,
      get() {
        throw new Error('read an unrelated parent value');
      },
    });
    expect(boot('linux', env)).toStrictEqual({ PATH: '/bin' });
  });

  it('canonicalizes Windows names for tools and sandbox discovery without repeated aliases', () => {
    const env = boot('win32', {
      ...UNLISTED,
      Path: 'tools',
      SYSTEMROOT: 'system',
      cOmSpEc: 'shell',
      PaThExt: '.COM;.EXE',
      UserProfile: 'profile',
      LocalAppData: 'local',
      AppData: 'roaming',
      TEMP: 'temporary',
      Https_Proxy: 'http://alias.invalid:8081',
      HTTPS_PROXY: 'http://proxy.invalid:8080',
      node_options: 'parent',
      Display: 'wrong-os',
      Xauthority: 'wrong-os',
      CFFIXED_USER_HOME: 'wrong-os',
    });
    expect(env).toStrictEqual({
      PATH: 'tools',
      SystemRoot: 'system',
      ComSpec: 'shell',
      PATHEXT: '.COM;.EXE',
      USERPROFILE: 'profile',
      LOCALAPPDATA: 'local',
      APPDATA: 'roaming',
      TEMP: 'temporary',
      HTTPS_PROXY: 'http://proxy.invalid:8080',
    });
  });

  it('runs both identity probes with the system ps, a fixed locale and the local timezone only', async () => {
    launch.execFile.mockImplementation((_file, _args, _options, done) => done(null, 'test'));
    const parent = {
      ...UNLISTED,
      ...FIXTURES,
      LC_ALL: 'de_DE',
      PATH: '/custom',
      TZ: 'UTC',
      HOME: '/home/test',
    };
    const probe = psProbe();
    await withParent('linux', parent, () =>
      Promise.all([probe.startTime(41), probe.commandLine(41)]),
    );
    expect(launch.execFile).toHaveBeenCalledTimes(2);
    for (const [file, , options] of launch.execFile.mock.calls) {
      expect(file).toBe('ps');
      expect(options.env).toStrictEqual({ PATH: '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC' });
    }
  });

  it('uses the system timezone when no TZ override is present', async () => {
    launch.execFile.mockImplementation((_file, _args, _options, done) => done(null, 'test'));
    await withParent('darwin', UNLISTED, () => psProbe().commandLine(41));
    expect(launch.execFile.mock.lastCall?.[2].env).toStrictEqual({
      PATH: '/usr/bin:/bin',
      LC_ALL: 'C',
    });
  });
});
