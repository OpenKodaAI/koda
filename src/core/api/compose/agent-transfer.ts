import type { Agents } from '../../agents';
import { createHistoryImporter, type EngineRuns } from '../../engine';
import type { TaintStore } from '../../guardrails';
import type { ProviderDirectory } from '../../providers';
import { renderSkill, sanitizeImportFile, skillDirectories } from '../../skills';
import * as archives from '../../storage';
import type { buildLibraries } from './libraries';
import type { Kernel } from './types';

const HOUR = 60 * 60 * 1000;

interface Deps {
  agents: Agents;
  libraries: ReturnType<typeof buildLibraries>;
  storage: archives.Storage;
  runs: EngineRuns;
  taint: TaintStore;
  directory: ProviderDirectory;
}

export function buildAgentTransfer(k: Kernel, d: Deps) {
  const { storage, libraries, directory } = d;
  const { skills } = libraries;
  const transfer = d.agents.attachTransfer({
    ...libraries.files,
    skills,
    history: createHistoryImporter(d.runs.ctx, d.taint),
    archives,
    blobs: storage.blobs,
    accounting: storage.accounting,
    domainBus: k.domainBus,
    renderSkill,
    sanitizeImportFile,
    skillDirectories,
    resolveModel(slug) {
      const match = directory
        .models()
        .find(
          (m) =>
            m.slug === slug &&
            m.available &&
            m.enabled &&
            m.profile.kind === 'chat' &&
            directory.isConnected(m.connectionId),
        );
      return match ? { providerId: match.connectionId, modelId: match.id } : null;
    },
  });
  const importAgents = storage.installAgentImport(transfer);
  let cancel: (() => void) | undefined;
  let pending: Promise<void> | undefined;
  let stopped = false;
  function schedule() {
    if (stopped) return;
    cancel = k.clock.setTimer(HOUR, () => {
      pending = maintain()
        .catch(() => k.logger.warn('review cleanup failed'))
        .finally(schedule);
    });
  }
  async function maintain() {
    transfer.maintain();
    await skills.maintain();
  }
  return {
    agents: { ...transfer.service, storage: storage.accounting.storage },
    storage: { ...storage.service, importAgents },
    start() {
      transfer.maintain();
      schedule();
    },
    async close() {
      stopped = true;
      cancel?.();
      await pending;
      transfer.close();
    },
  };
}
