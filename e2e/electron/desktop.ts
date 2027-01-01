import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  expect,
  test as base,
  type Electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { assertCanaryFree, makeCanary } from '../../test/canaries';
import {
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeRoute,
} from '../../test/fake-provider-http';
import { programsOf } from '../../test/invariants';
import { launch, launchAgain, runFlag, startObservedWindow } from './launch';

const AUTH_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key'] as const;

/** Compare only counts and membership, so a failed assertion cannot print credential values. */
export function expectProviderAuth(
  server: FakeProviderServer,
  expected: Partial<Record<(typeof AUTH_HEADERS)[number], readonly string[]>>,
) {
  for (const name of AUTH_HEADERS) {
    const keys = expected[name] ?? [];
    const observed = new Set(
      server.requests.map(({ headers }) => headers[name]).filter((value) => value !== undefined),
    );
    expect(observed.size, name).toBe(keys.length);
    for (const key of keys) {
      expect(observed.has(name === 'authorization' ? 'Bearer ' + key : key), name).toBe(true);
    }
  }
}

interface Options {
  provider?: FakeProviderServer;
  renderer?: string;
  terminalFixture?: true;
  args?: string[];
  beforeNavigation?: boolean;
  observeInitial?: (page: Page) => void;
}

function directory(root: string, name: string) {
  const path = join(root, name);
  mkdirSync(path, { mode: 0o700, recursive: true });
  return path;
}

/** L28 I2 and I8. One disposable tree per scenario, with every restart, profile and workspace. */
export class DesktopScenario {
  // `native` also turns the short names of Windows into the long ones, as the Core does.
  private readonly root = realpathSync.native(mkdtempSync(join(tmpdir(), 'koda-e-')));
  private readonly ended = programsOf([this.root]);
  readonly dataDir = directory(this.root, 'data');
  readonly homeDir = directory(this.root, 'home');
  readonly terminalFixture = join(this.homeDir, 'terminal-fixture');
  // HOME/Koda is the agent workspace. Putting the configuration root at HOME would place
  // that workspace on L09's denylist for the application profile (XDG_CONFIG_HOME/Koda).
  private readonly config = directory(this.homeDir, '.config');
  private readonly dataHome = directory(this.homeDir, '.local/share');
  private readonly cache = directory(this.homeDir, '.cache');
  private readonly roaming = directory(this.homeDir, 'AppData/Roaming');
  private readonly local = directory(this.homeDir, 'AppData/Local');
  readonly profile = directory(this.root, 'profile');
  private readonly temporary = directory(this.root, 'tmp');
  private readonly parent = makeCanary();
  readonly passphrase = makeCanary();
  private readonly providerKeys: string[] = [];
  private readonly providers: FakeProviderServer[] = [];
  private readonly apps = new Set<ElectronApplication>();
  private readonly payloads: unknown[] = [];
  /**
   * Set by a test that crashes a process: a minidump is a part of its memory, which on macOS has its
   * environment too. No dump leaves the computer (L29 §5.9.2), and those tests look at what does.
   */
  dumpsMemory = false;

  constructor(private readonly electron: Electron) {}

  providerKey(prefix: string) {
    const key = prefix + makeCanary();
    this.providerKeys.push(key);
    return key;
  }

  async provider(routes: FakeRoute[]) {
    const server = await startFakeProviderServer(routes);
    this.providers.push(server);
    return server;
  }

  private environment() {
    const env: Record<string, string> = {
      HOME: this.homeDir,
      USERPROFILE: this.homeDir,
      CFFIXED_USER_HOME: this.homeDir,
      APPDATA: this.roaming,
      LOCALAPPDATA: this.local,
      XDG_CONFIG_HOME: this.config,
      XDG_CACHE_HOME: this.cache,
      XDG_DATA_HOME: this.dataHome,
      TMP: this.temporary,
      TEMP: this.temporary,
      TMPDIR: this.temporary,
      KODA_PARENT_CANARY: this.parent,
      KODA_DATA_DIR: this.dataDir,
    };
    // In particular Xvfb needs its authorization file path in both desktop launches.
    for (const key of [
      'PATH',
      'SystemRoot',
      'WINDIR',
      'PATHEXT',
      'ComSpec',
      'DISPLAY',
      'XAUTHORITY',
    ]) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    return env;
  }

  async launch({
    provider,
    renderer,
    terminalFixture,
    args,
    observeInitial,
    beforeNavigation,
  }: Options = {}) {
    const env = this.environment();
    if (terminalFixture) env['SHELL'] = this.terminalFixture;
    if (provider) env['KODA_TEST_PROVIDER_BASE'] = provider.url;
    if (renderer) env['ELECTRON_RENDERER_URL'] = renderer;
    const app = await launch(this.electron, env, this.profile, this.payloads, args);
    this.apps.add(app);
    app.once('close', () => this.apps.delete(app));
    const profiles = await app.evaluate(async ({ app, session }) => {
      await app.whenReady();
      return [
        app.getPath('userData'),
        app.getPath('sessionData'),
        session.defaultSession.storagePath,
      ];
    });
    if (profiles.some((path) => !path || realpathSync(path) !== this.profile)) {
      throw new Error('Electron did not keep the locked disposable profile');
    }
    if (beforeNavigation) return app;
    const initial = await startObservedWindow(app);
    observeInitial?.(initial);
    return app;
  }

  launchAgain(args?: string[], expected?: number) {
    return launchAgain(this.environment(), this.profile, args, expected);
  }

  runFlag(args: string[]) {
    return runFlag(this.environment(), this.profile, args);
  }

  /** Capture the isolated renderer only after it dismisses the credential form. */
  async captureRenderer(page: Page) {
    this.payloads.push(
      await page.evaluate(() => {
        if (location.protocol !== 'app:' || location.host !== 'koda')
          throw new Error('Unexpected renderer');
        return {
          html: document.body.innerHTML,
          controls: Array.from(
            document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea'),
            (field) => field.value,
          ),
          local: { ...localStorage },
          session: { ...sessionStorage },
          history: history.state,
        };
      }),
    );
  }

  async dispose() {
    try {
      const apps = await Promise.allSettled([...this.apps].map((app) => app.close()));
      const servers = await Promise.allSettled(this.providers.map((server) => server.close()));
      await assertCanaryFree({
        roots: [this.root],
        ...(this.dumpsMemory ? { memory: ['Crashpad'] } : {}),
        markers: [this.parent, this.passphrase],
        providerKeys: this.providerKeys,
        requests: this.providers.flatMap((server) => server.requests),
        payloads: this.payloads,
      });
      if ([...apps, ...servers].some((result) => result.status === 'rejected')) {
        throw new Error('Desktop fixture failed to shut down');
      }
      await this.ended();
    } finally {
      rmSync(this.root, { recursive: true, force: true });
    }
  }
}

export const test = base.extend<{ desktop: DesktopScenario }>({
  desktop: async ({ playwright }, use) => {
    const desktop = new DesktopScenario(playwright._electron);
    try {
      await use(desktop);
    } finally {
      await desktop.dispose();
    }
  },
});
