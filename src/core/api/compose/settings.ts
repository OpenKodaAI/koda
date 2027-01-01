import { isAbsolute } from 'node:path';
import { KodaError } from '../../kernel';
import type { CoveredSigning } from './covered';
import type { Agents } from '../../agents';
import type { ConversationsModule } from '../../engine';
import {
  LEGACY_IMPORTED_META,
  NO_ACTIVE_RUNS,
  createGitConfig,
  createSettings,
  withFullName,
  type ActiveRuns,
  type SettingsCoveredWrites,
  type SettingsService,
} from '../../settings';
import { noHostBridge } from '../port-defaults';
import type { Late } from './late';
import { buildInfo } from './m11-build';
import type { Kernel } from './types';

/**
 * Step 3 of the M1 breakdown §2.5 (L26): settings, profile and first run. Agents and
 * conversations are built after it and read at call time; runs are M3 (`NO_ACTIVE_RUNS`).
 */
export function buildSettings(
  k: Kernel,
  agents: Late<Agents>,
  engine: Late<ConversationsModule>,
  m3:
    | { covered: SettingsCoveredWrites; activeRuns: ActiveRuns; signing: CoveredSigning }
    | undefined = undefined,
): SettingsService {
  const { ports, opened } = k;
  const platform = ports.runtime.platform;
  const { layout } = opened;
  const settings = createSettings({
    db: k.db,
    feed: k.feed,
    meta: k.meta,
    clock: k.clock,
    logger: k.logger,
    emit: (name, payload) => k.bus.emit(name, payload),
    host: ports.hostBridge ?? noHostBridge,
    osUser: withFullName(ports.osUser, platform),
    gitConfig: ports.gitConfig ?? createGitConfig({ osUser: ports.osUser, platform }),
    platform,
    folders: {
      ...{ dataDir: layout.root, logsDir: layout.logs, crashDir: layout.crash },
      ...(ports.resourcesDir ? { resourcesDir: ports.resourcesDir } : {}),
    },
    build: buildInfo(k),
    agents: {
      outputFolder(id) {
        if (!agents.get().directory.get(id)) throw new KodaError('agent.not_found');
        const dir = m3?.signing.effective('agents', id)?.output_dir;
        if (typeof dir !== 'string' || !isAbsolute(dir)) throw new KodaError('storage.invalid_dir');
        return dir;
      },
      workspaceLead: () => Promise.resolve(agents.get().directory.lead()),
      firstAgent: () => Promise.resolve(agents.get().directory.firstCreated()),
      outputFolders: () => Promise.resolve(agents.get().directory.outputFolders()),
      liveAgents: () => Promise.resolve(agents.get().directory.activeIds()),
    },
    conversations: {
      openDm: (agentId) =>
        Promise.resolve({ id: engine.get().service.openDm(agentId).conversation.id }),
    },
    // L06 runs (M3, S) and M's covered `guardrails.*` rows (L09 §2.5).
    activeRuns: m3?.activeRuns ?? NO_ACTIVE_RUNS,
    ...(m3 ? { covered: m3.covered } : {}),
  });
  if (ports.hostBridge) {
    // L30 §5.10.1: the UI-phase settings are read from main and imported once (not in safe mode,
    // L01 §5.3); then L26 §5.7: the login item as the OS reports it.
    const needsImport = !k.config.safeMode && k.meta.get(LEGACY_IMPORTED_META) === undefined;
    const imported = needsImport ? settings.importLegacyFromHost() : Promise.resolve();
    void imported
      .then(() => settings.syncLoginItem())
      .catch((error: unknown) => k.logger.warn('boot settings sync failed', { error }));
  }
  return settings;
}
