import { mcpStoragePaths } from './m5-storage-paths';
import { transientContent } from './restore';
import { realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { buildContent } from './content';
import type { EngineRuns } from '../../engine';
import { vectorBytes } from '../../memory';
import { agentStorage } from './agent-scope';
import type { CoveredSigning } from './covered';
import type { Repairs } from './m11-repairs';
import { randomBytes, randomInt } from 'node:crypto';
import { MIGRATIONS, defaultFreeDiskBytes } from '../../db';
import type { Secrets } from '../../secrets';
import type { InboxService } from '../../inbox';
import type { SearchService } from '../../search';
import type { Providers } from '../../providers';
import {
  createStorage,
  storageSettings,
  type CoreRestart,
  type ImportSanitizer,
  type Storage,
  type WipeParticipants,
} from '../../storage';
import { realFolder, type Logger } from '../../kernel';
import { restoreSeal } from '../../remote';
import { settingsImportSanitizer } from '../../settings';
import { skillsImportSanitizer } from '../../skills';
import { noHostBridge } from '../port-defaults';
import type { CoreHost } from '../ports';
import type { Late } from './late';
import type { Kernel } from './types';

/**
 * L02 §4.4, §5.11: a restore, import or wipe takes effect at the next Core start. With a
 * supervisor, the Core drains and asks to be started again (`CoreHost.restartNormally`); headless,
 * the change waits for the next `koda-core` start, and the request is logged.
 */
export function coreRestart(host: CoreHost | undefined, logger: Logger): CoreRestart {
  return {
    request(reason) {
      logger.info('core restart requested', { reason });
      if (host) host.restartNormally();
      else logger.warn('no supervisor: the change applies at the next start', { reason });
    },
  };
}

/** Providers' `import.sanitize` contribution, read when an import or restore seals (late). */
function providersSanitizer(providers: Late<Providers>): ImportSanitizer {
  return {
    name: 'providers',
    sanitize: (conn) => providers.get().importSanitizer.sanitize(conn),
    endpoints: (conn) => providers.get().importSanitizer.endpoints(conn),
  };
}

/**
 * Step 7 of the M1 breakdown §2.5 (L02 M1): jobs, blobs, backups, export/import and wipe. Built
 * before the modules that enqueue jobs; `bootStorage` runs once their job handlers are registered.
 */
export function buildStorage(
  k: Kernel,
  deps: {
    secrets: Secrets;
    m5?: Pick<
      WipeParticipants,
      | 'removeVendorHooks'
      | 'mcpRevokeAll'
      | 'integrationsRevokeAll'
      | 'devicesRevokeAll'
      | 'hostsWipeRemoteData'
      | 'removeWorktrees'
      | 'stopWork'
    >;
    search: Late<SearchService>;
    /** The other owners of projections (L02 §2.4). They are built after this module. */
    repairs: Late<Repairs>;
    inbox: Late<Pick<InboxService, 'prune'>>;
    providers: Late<Providers>;
    signing: CoveredSigning;
    runs: Late<EngineRuns>;
    libraryPaths(id: string): readonly string[];
    content: Late<ReturnType<typeof buildContent>>;
    purgeTrash: () => Promise<unknown>;
  },
): Storage {
  const { ports, overrides, opened } = k;
  const m5 = deps.m5;
  const home = ports.osUser.homeDir;
  // Resolve only the OS-supplied prefix. A subsequent redirect below it must still fail.
  const canonicalHome = home && realFolder(home);
  const homePath = (folder: string) =>
    home && canonicalHome && folder.startsWith(home + sep)
      ? join(canonicalHome, folder.slice(home.length + 1))
      : folder;
  return createStorage({
    readers: k.readers,
    content: {
      async retain() {
        const { uploads, artifacts } = deps.content.get();
        await uploads.expire();
        await artifacts.retain();
        await deps.purgeTrash();
        deps.inbox.get().prune();
      },
      reconcile: (stopped) => deps.content.get().uploads.reconcile(stopped),
    },
    db: k.db,
    feed: k.feed,
    meta: k.meta,
    events: k.events,
    clock: k.clock,
    ids: k.ids,
    logger: k.logger,
    random: () => randomInt(0x100000000) / 0x100000000,
    randomToken: () => randomBytes(16).toString('base64url'),
    dataDir: realpathSync.native(opened.layout.root),
    runTemp: k.runTemp,
    mcpRoot: () => mcpStoragePaths(k).root,
    domainBus: k.domainBus,
    agentFolders(id) {
      const scope = agentStorage(k, id, deps.signing.effective('agents', id));
      return { ...scope, outputDir: homePath(scope.outputDir) };
    },
    pathsHeldOpen: (id) => [
      ...deps.runs.get().registry.pathsHeldOpen(id),
      ...deps.libraryPaths(id),
    ],
    vectorBytes: (id) => vectorBytes(k.db.conn, id, k.db.vector),
    appVersion: opened.appVersion,
    migrations: ports.migrations ?? MIGRATIONS,
    freeDiskBytes: ports.freeDiskBytes ?? defaultFreeDiskBytes,
    bridge: ports.hostBridge ?? noHostBridge,
    settings: storageSettings(
      k.settings,
      async () => canonicalHome ?? (await ports.osUser.info()).homeDir,
    ),
    paths: deps.secrets.paths,
    secrets: {
      // L02 §5.11 step 7: the vault drops its keys and caches; the Core restarts right after.
      forget: () => deps.secrets.vault.close(),
      // L02 §5.10's list already names every L03 table an export empties.
      exportExcludedTables: () => [],
    },
    projections: {
      fts: () => {
        const search = deps.search.get();
        search.rebuild();
        return search.rebuilt();
      },
      vectors: () => deps.repairs.get().vectors(),
      messages: () => deps.repairs.get().messages(),
      inbox: () => deps.repairs.get().inbox(),
      usage: () => deps.repairs.get().usage(),
      development: () => deps.repairs.get().development(),
    },
    restart: coreRestart(ports.host, k.logger),
    // L02 §5.10, AC 41: providers resets imported credentials and lists custom endpoints; M's
    // `COVERED_ROWS` sanitizer resets covered rows and seals them (L03 §5.14 lifecycle) on an
    // import and a foreign restore.
    temporary: transientContent,
    sanitizers: [
      providersSanitizer(deps.providers),
      settingsImportSanitizer({ here: (key) => k.settings.get(key), now: () => k.clock.now() }),
      skillsImportSanitizer,
    ],
    prepareSeal: deps.secrets.rowMac.prepareReplacement,
    reviewRestore: deps.secrets.rowMac.reviewRestore,
    devices: restoreSeal,
    ...overrides.storage,
    participants: {
      ...m5,
      ...overrides.storage?.participants,
    },
  });
}

/** Leave the runner idle until the content owners have recovered. */
export function bootStorage(k: Kernel, storage: Storage): void {
  storage.boot({
    wiped: k.opened.wiped,
    uncleanShutdown: k.facts.previousShutdown === 'running',
    safeMode: k.config.safeMode,
  });
  k.bus.on('core.stopping', () => void storage.stop());
}
