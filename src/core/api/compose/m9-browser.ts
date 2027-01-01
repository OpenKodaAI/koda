import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import { BrowserBuildsSchema, type BrowserBuilds } from '@koda/contracts/browser-builds';
import type { ComputerStatus } from '@koda/contracts/entities/computer';
import { parseEventPayload } from '@koda/contracts/events';
import { SETTINGS_REGISTRY, type SettingKey, type SettingValue } from '@koda/contracts/settings';
import type { ComputerServices } from '@koda/contracts/rpc/connection-service';
import {
  createBrowserEngine,
  createInstaller,
  createProfileFolders,
  createProfiles,
  findChannel,
  loadChromium,
  pinnedRevision,
  programOf,
  startsOnce,
  type Browser,
  type EngineDeps,
  type Profiles,
} from '../../computer';
import { resourceDirs } from '../../catalogue';
import {
  createBrowserDialer,
  createBrowserEgress,
  createPinnedDownload,
  ownAddresses,
  randomToken,
  trackOwnPorts,
  type BrowserEgressEvents,
} from '../../egress-proxy';
import type { JsonValue } from '../../db';
import type { EngineRuns } from '../../engine';
import { KodaError } from '../../kernel';
import { openZipEntry, readZipDirectory } from '../../storage';
import type { TerminalSessions } from '../../terminals';
import type { M3Area } from './m3';
import { localReach } from './m9-browser-access';
import { hostPages } from './m10-host-pages';
import type { HostForwards } from '../../hosts';
import { browserEnv } from './m9-browser-env';
import { kodaPorts } from './runner-web';
import type { Kernel } from './types';

/** The browser, its profiles and its installation (L23 §5.1, §5.2). */
export interface BrowserArea {
  engine: Browser;
  profiles: Profiles;
  /** A browser that starts now has no window. */
  headless(): boolean;
  /** `computer.status.browser`. */
  status(): ComputerStatus['browser'];
  services: {
    computer: Pick<NonNullable<ComputerServices['computer']>, 'browser'>;
    browser: NonNullable<ComputerServices['browser']>;
  };
  start(): void;
  close(): Promise<void>;
}

type Environment = Readonly<Record<string, string | undefined>>;
const Manifest = z.object({ browserBuilds: BrowserBuildsSchema.optional() });

export function buildBrowser(
  k: Kernel,
  deps: {
    m3: Pick<M3Area, 'procs' | 'guardrails'>;
    runs: Pick<EngineRuns, 'ctx'>;
    terminals: Pick<TerminalSessions, 'listeners' | 'hostListeners'>;
    forwards: Pick<HostForwards, 'lend' | 'all'>;
    /** The Core of a host: the screen of its user, where a window can open (L23 §5.11). */
    screen?: (() => Environment | null) | undefined;
  },
  /** Tests only. */
  test: Partial<Pick<EngineDeps, 'chromiumSandbox'>> & { ownPorts?: () => readonly number[] } = {},
): BrowserArea {
  const { root } = k.opened.layout;
  const platform = k.ports.runtime.platform as NodeJS.Platform;
  const arch = k.ports.runtime.arch ?? process.arch;
  const logger = k.logger.child({ module: 'browser' });
  const read = browserSettings(k);
  const { processes, egress, killEngaged } = deps.m3.procs;
  const bridge = k.ports.hostBridge;
  const engineRoot = join(root, 'ms-playwright');
  const how = {
    ...(test.chromiumSandbox === undefined ? {} : { chromiumSandbox: test.chromiumSandbox }),
    disclaim: k.ports.disclaim,
  };

  const invalidate = () => {
    k.db.write((tx) =>
      k.feed.append(tx, [{ topic: 'computer', entityId: null, op: 'invalidate' }]),
    );
  };
  const { screen } = deps;
  const headless = () => read.headless() || (screen !== undefined && screen() === null);
  const env = (windowless: boolean) => {
    const at = screen?.() ?? {};
    return browserEnv({
      ...{ platform, enginesDir: engineRoot, headless: windowless },
      source: { ...process.env, ...at },
      xAuthority: screen ? at['XAUTHORITY'] : k.ports.xAuthority,
    });
  };
  const report: EngineDeps['report'] = async (child) => {
    // Whether a profile is in use changes with its browser.
    invalidate();
    await bridge?.call('computer.browserProcess', child);
  };
  const register = { registry: processes.registry, platform, report, logger };

  let builds: BrowserBuilds | undefined;
  const installer = createInstaller({
    root: engineRoot,
    temporaryRoot: join(root, 'browser-install'),
    platform,
    arch,
    revision: pinnedRevision,
    build: () => {
      builds ??= readBuilds(k);
      return builds[`${platform}-${arch}` as keyof BrowserBuilds];
    },
    engine: () => read.engine(),
    channel: (channel) => findChannel(channel, { platform, env: process.env }),
    download: createPinnedDownload({ egress, owner: 'browser-install' }),
    zip: { list: readZipDirectory, open: openZipEntry },
    launches: (path) => startsOnce(path, { ...register, chromium: loadChromium, env, ...how }),
    onChange: invalidate,
    clock: k.clock,
    ids: k.ids,
    logger,
  });

  const ports = trackOwnPorts();
  const nameOf = k.db.conn
    .prepare<[string], string>('select name from agents where id = ?')
    .pluck();
  const choice = k.db.conn
    .prepare<[string], string>('select browser_profile from agents where id = ?')
    .pluck();
  const folders = createProfileFolders(join(root, 'browser-profiles'));
  const ownPorts = test.ownPorts ?? (async () => [...ports.list(), ...(await kodaPorts.list())]);
  const engine = createBrowserEngine({
    clock: k.clock,
    ids: k.ids,
    logger,
    platform,
    downloadsRoot: join(root, 'browser-downloads'),
    folders,
    egress: createBrowserEgress({
      dialer: createBrowserDialer(),
      events: blockedEvents(k),
      killEngaged,
      ownPorts,
      ownAddresses,
      token: randomToken,
      logger,
    }),
    registry: processes.registry,
    installer,
    env,
    chromium: loadChromium,
    settings: () => ({
      enabled: read.enabled(),
      headless: headless(),
      idleMinutes: read.idleMinutes(),
    }),
    mayReach: localReach(k, {
      policy: deps.m3.guardrails.policy,
      checkout: (runId) => deps.runs.ctx.git?.network(runId),
      terminals: deps.terminals,
      hosts: hostPages({
        ownPorts,
        forwards: deps.forwards,
        listeners: () => deps.terminals.hostListeners(),
      }),
    }),
    windowAgent(profileId) {
      const agentId = profiles.agentOf(profileId);
      return agentId === null ? null : (nameOf.get(agentId) ?? null);
    },
    onProfileUsed: (profileId) => profiles.used(profileId),
    report,
    programOf: programOf(platform, processes.probe),
    ...how,
  });
  const profiles: Profiles = createProfiles({
    db: k.db,
    feed: k.feed,
    events: k.events,
    clock: k.clock,
    ids: k.ids,
    folders,
    choice: (agentId) => choice.get(agentId) ?? 'own',
    engine: () => read.engine(),
    browser: engine,
  });

  return {
    ...{ engine, profiles, headless },
    status() {
      const { installFailed: _failed, installing, channels, ...state } = engine.status();
      const reason = installer.failure();
      const chosen = read.engine();
      return {
        ...state,
        enabled: read.enabled(),
        engine: chosen,
        engineInstalled:
          chosen === 'playwright-chromium' ? state.engineInstalled : channels.includes(chosen),
        ...(installing ? { installing } : {}),
        ...(reason ? { installFailed: reason } : {}),
        channels: [...channels],
      };
    },
    services: {
      computer: {
        browser: {
          async install() {
            await engine.install(new AbortController().signal);
            return { value: { ok: true as const }, changeSeq: k.feed.head() };
          },
        },
      },
      browser: {
        profiles: {
          list: () => profiles.list(),
          create: ({ name }, { principal }) => profiles.create(name, principal),
          rename: ({ id, name }, { principal }) => profiles.rename(id, name, principal),
          clearData: ({ id }, { principal }) => profiles.clearData(id, principal),
          delete: ({ id }, { principal }) => profiles.remove(id, principal),
        },
      },
    },
    start() {
      // The one of a host is made at its first use there (L23 AC 38).
      if (!screen) profiles.ensureShared();
      void engine.sweep();
    },
    async close() {
      await engine.shutdown();
      ports.stop();
    },
  };
}

/** The settings table with the defaults of L26, because a start cannot wait for a promise. */
function browserSettings({ settings }: Pick<Kernel, 'settings'>) {
  const read =
    <K extends Extract<SettingKey, `computer.browser.${string}`>>(key: K) =>
    (): SettingValue<K> => {
      const { schema, default: preset } = SETTINGS_REGISTRY[key];
      const stored = schema.safeParse(settings.get(key));
      if (stored.success) return stored.data as SettingValue<K>;
      if (!('value' in preset)) throw new KodaError('core.internal', { detail: `default ${key}` });
      return preset.value as SettingValue<K>;
    };
  return {
    enabled: read('computer.browser.enabled'),
    headless: read('computer.browser.headless'),
    engine: read('computer.browser.engine'),
    idleMinutes: read('computer.browser.contextIdleMinutes'),
  };
}

/** `egress.blocked` (L09 §3.4). The listener serves every run of the profile, so it names none. */
function blockedEvents(k: Pick<Kernel, 'db' | 'events'>): BrowserEgressEvents {
  return {
    blocked({ host, reason }) {
      const parsed = parseEventPayload('egress.blocked', { host, reason, context: 'browser' });
      if (!parsed.success) throw new KodaError('core.internal', { detail: 'bad egress.blocked' });
      k.db.write((tx) =>
        k.events.append(tx, {
          name: 'egress.blocked',
          principal: 'system',
          payload: parsed.data as Record<string, JsonValue>,
        }),
      );
    },
  };
}

/** The pinned archives. A build of a developer has none and offers Chrome and Edge only. */
function readBuilds(k: Kernel): BrowserBuilds {
  const dirs = k.ports.resourcesDir ? [k.ports.resourcesDir] : resourceDirs(import.meta.url);
  const file = dirs.map((dir) => join(dir, 'build-manifest.json')).find((path) => existsSync(path));
  if (file === undefined) return {};
  try {
    return Manifest.parse(JSON.parse(readFileSync(file, 'utf8'))).browserBuilds ?? {};
  } catch {
    k.logger.warn('browser.manifest_invalid');
    return {};
  }
}
