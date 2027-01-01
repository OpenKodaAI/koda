import { tmpdir } from 'node:os';
import type { Principal } from '@koda/contracts/principal';
import type { Hello, SystemInfo } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import {
  createDomainBus,
  createEventBus,
  workerEntry,
  type CoreConfig,
  type KernelEvents,
} from '../../kernel';
import {
  createChangeFeed,
  createEventStore,
  createKernelMeta,
  createReaderPool,
  createSettingsRepository,
  keepCheckpoints,
} from '../../db';
import { createRunTemp } from '../../storage';
import { recordBoot } from '../boot-record';
import type { CoreOverrides, CorePorts, Kernel, Opened } from './types';

/** Step 1 of the M1 breakdown §2.5: kernel services and the boot record (L01 §5.2 step 6). */
export function buildKernel(
  config: CoreConfig,
  ports: CorePorts,
  overrides: CoreOverrides,
  opened: Opened,
): Kernel & { instanceId: string; dataEpoch: string } {
  const { clock, ids, logger } = ports;
  const { db, appVersion, schemaHead } = opened;
  const bus = createEventBus<KernelEvents>((error, name) =>
    logger.error('event handler failed', { event: String(name), error }),
  );
  const domainBus = createDomainBus((error, name) =>
    logger.error('domain event handler failed', { event: name, error }),
  );
  const meta = createKernelMeta({ db, clock });
  const events = createEventStore({ db, clock, ids });
  const feed = createChangeFeed({ db, clock, bus, drops: ports.faults?.drops });
  const settings = createSettingsRepository({ db, feed, clock });
  // It starts a thread at the first read (L01 §5.2 step 9).
  const readers = createReaderPool({
    file: opened.layout.db,
    entry: workerEntry(import.meta.url, 'reader-entry.ts', 'reader-entry.js'),
    clock,
    logger,
  });
  keepCheckpoints({ db, readers, clock });
  const record = recordBoot({
    db,
    meta,
    events,
    clock,
    ids,
    config,
    appVersion,
    schemaHead,
    opened,
  });
  if (record.previousShutdown === 'running') logger.warn('previous shutdown was not clean');
  logger.info('core opened', {
    flavour: config.flavour,
    coreEpoch: config.coreEpoch,
    schemaHead,
    bootId: record.bootId,
  });
  return {
    config,
    ports,
    overrides,
    opened,
    clock,
    ids,
    logger,
    db,
    readers,
    bus,
    domainBus,
    meta,
    events,
    feed,
    settings,
    runTemp: createRunTemp({
      ...{ temp: overrides.storage?.osTmpDir ?? tmpdir(), dataDir: opened.layout.root, clock },
      instanceId: () => record.instanceId,
    }),
    instanceId: record.instanceId,
    dataEpoch: record.dataEpoch,
    facts: {
      bootId: record.bootId,
      previousShutdown: record.previousShutdown,
      previousBootStable: record.previousBootStable,
      ...(record.previousVersion ? { previousVersion: record.previousVersion } : {}),
      startedAt: opened.startedAt,
    },
  };
}

/** `system.info` and `system.hello`; `capabilities` is read at each call (filled after routing). */
export function buildIdentity(
  k: Kernel & { instanceId: string; dataEpoch: string },
  capabilities: () => readonly string[],
): { info(): SystemInfo; hello(principal: Principal): Hello; buildId: string } {
  const { config, ports, opened, feed } = k;
  const buildId = config.buildId ?? 'dev';
  return {
    buildId,
    info: () => ({
      coreVersion: opened.appVersion,
      contractVersion: CONTRACT_VERSION,
      dataDir: opened.layout.root,
      schemaHead: opened.schemaHead,
      platform: ports.runtime.platform,
      node: ports.runtime.node,
      ...(ports.runtime.electron ? { electron: ports.runtime.electron } : {}),
      safeMode: config.safeMode,
    }),
    hello: (principal) => ({
      contractVersion: CONTRACT_VERSION,
      coreVersion: opened.appVersion,
      buildId,
      instanceId: k.instanceId,
      dataEpoch: k.dataEpoch,
      coreEpoch: config.coreEpoch,
      changeSeqHead: feed.head(),
      capabilities: [...capabilities()],
      safeMode: config.safeMode,
      principal,
    }),
  };
}
