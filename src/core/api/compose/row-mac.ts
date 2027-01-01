import {
  coveredSettingsFilter,
  createIntegrityFacade,
  interimStateSource,
  liveCoveredEntries,
  type CoveredRows,
  type IntegrityFacade,
  type Secrets,
} from '../../secrets';
import { recoveryDir } from './agent-scope';
import type { CorePorts, Kernel } from './types';

/**
 * Step 2 of the M3 breakdown §2.5 (package M, L03 §5.14): every owner's `COVERED_ROWS` entry is
 * registered before anything reads a covered row (L03's `trusted_folders` is registered by
 * `createSecrets`), then the one-time seal (R104) runs and the load-time verification is armed
 * for every unlock. Returns the `guardrails.reviewIntegrity` facade.
 */
export function buildRowMac(k: Kernel, secrets: Secrets): IntegrityFacade {
  registerCoveredRows(k.ports, secrets.coveredRows);
  void secrets.rowMac.start();
  const { integrity, reader } = secrets.rowMac;
  // Every `guardrails.*` read through the kernel's settings is verified (adv-m3 tools #2).
  k.settings.coverReads?.(coveredSettingsFilter(reader));
  return createIntegrityFacade({
    integrity,
    feed: k.feed,
    source: interimStateSource({ db: k.db, reader, integrity, settings: k.settings }),
  });
}

/** The failed-start dialog must use the same reset policy before there is a live Core. */
export function registerCoveredRows(ports: CorePorts, registry: CoveredRows) {
  for (const entry of liveCoveredEntries(ports.runtime.platform, (id) =>
    recoveryDir({ ports }, id),
  )) {
    registry.register(entry);
  }
}
