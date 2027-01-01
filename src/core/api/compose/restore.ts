import { clearMcpReview } from '../../mcp';
import { clearAgentReviews } from '../../agents';
import { clearMediaCheckpoints } from '../../knowledge';
import { clearSkillReviews } from '../../skills';
import { sanitizeUploads } from '../../uploads';
import { KodaError } from '../../kernel';
import { restoreSeal } from '../../remote';
import { providersImportSanitizer } from '../../providers';
import { createCoveredSanitizer, createSecretsRegistry, prepareBootSeal } from '../../secrets';
import {
  abandonGoBack,
  temporaryContentSanitizer,
  sealLocalRestore,
  sealReplacement,
  stageRestoreRequest,
  type SealDevices,
  type StorageLayout,
} from '../../storage';
import { registerCoveredRows } from './row-mac';
import type { CorePorts } from './types';

export const transientContent = temporaryContentSanitizer({
  clearMcpReview,
  clearAgentReviews,
  clearMediaCheckpoints,
  clearSkillReviews,
  sanitizeUploads,
});

/** Runs only on the supervisor's restore request, while the directory lock excludes old writers. */
export function bootRestore(layout: StorageLayout, ports: CorePorts, known: ReadonlySet<string>) {
  const request = stageRestoreRequest(layout, {
    clock: ports.clock,
    ids: ports.ids,
    logger: ports.logger,
    isKnownHead: (head) => known.has(head),
    ...(ports.freeDiskBytes ? { freeDiskBytes: ports.freeDiskBytes } : {}),
  });
  if (!request) return undefined;
  const { instanceId, readCurrent, goBack } = request;
  const { clock, hostBridge } = ports;
  const registry = createSecretsRegistry();
  registerCoveredRows(ports, registry);
  const options = {
    source: 'restore' as const,
    goBack,
    instanceId,
    sanitizers: [transientContent, providersImportSanitizer],
    // A damaged database can still open, and then a device that was removed could be missing in it.
    sealDevices: ((next, sealing) =>
      readCurrent((current) =>
        current.pragma('quick_check', { simple: true }) === 'ok'
          ? restoreSeal.sealRestore(current, next, sealing)
          : undefined,
      ) ?? restoreSeal.sealRestore(null, next, sealing)) satisfies SealDevices,
  };
  function local() {
    if (ports.runtime.platform === 'darwin' && hostBridge) {
      throw new KodaError('core.invalid_config', {
        detail: 'Keychain restore requires asynchronous boot',
      });
    }
    sealLocalRestore(layout, ports, {
      ...options,
      sanitizers: [
        ...options.sanitizers,
        createCoveredSanitizer({ registry, now: () => clock.now() }),
      ],
    });
  }
  /** A copy that cannot be sealed now cannot be sealed at the next start either. */
  const ending = (error: unknown): never => {
    if (goBack) abandonGoBack(layout);
    throw error;
  };
  async function desktop() {
    if (!hostBridge || ports.runtime.platform !== 'darwin') return local();
    await sealReplacement(
      layout,
      {
        clock,
        ids: ports.ids,
        prepareSeal: () =>
          prepareBootSeal({
            registry,
            clock,
            instanceId,
            readCurrent,
            bridge: hostBridge,
            platform: ports.runtime.platform,
          }),
      },
      options,
    );
  }
  return {
    local() {
      try {
        local();
      } catch (error) {
        ending(error);
      }
    },
    desktop: () => desktop().catch(ending),
  };
}
