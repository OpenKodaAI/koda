import { randomUUID } from 'node:crypto';
import { runtimeEnvironment } from './environment';
import { createProcesses } from '../../processes';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import {
  createEventStore,
  createKernelMeta,
  createSettingsRepository,
  type Db,
  type ChangeFeed,
} from '../../db';
import {
  KodaError,
  createDomainBus,
  type Clock,
  type IdGenerator,
  type Logger,
} from '../../kernel';
import { createSecrets, liveCoveredEntries } from '../../secrets';
import type { InstallDeps } from './ports';
export const caller = { principal: 'local-desktop', clientId: 'test' } as const;
export async function fixture(
  t: { db: Db; feed: ChangeFeed; ids: IdGenerator; clock: Clock; logger: Logger; dir: string },
  dir: { path: string },
  terminal: InstallDeps['terminals']['spawnForSignIn'],
) {
  const events = createEventStore(t),
    meta = createKernelMeta(t);
  t.db.write((tx) => {
    meta.set(tx, 'instance.id', t.ids.ulid());
    meta.set(tx, 'data.epoch', t.ids.ulid());
  });
  const secrets = createSecrets({
    ...t,
    events,
    meta,
    platform: 'linux',
    dataDir: t.dir,
    homeDir: async () => dir.path,
    keyWrapper: undefined,
    bridge: {
      call: async () => {
        throw new KodaError('core.no_host');
      },
    },
    scryptCost: { N: 1024, r: 8, p: 1 },
  });
  for (const entry of liveCoveredEntries('linux')) secrets.coveredRows.register(entry);
  await secrets.rowMac.start();
  await secrets.api.vaultSetup(
    { method: 'passphrase', passphrase: t.ids.ulid() },
    caller.principal,
  );
  await secrets.rowMac.load();
  const source = { PATH: dir.path, HOME: dir.path, NOT_ALLOWED: 'bad' };
  const deps: InstallDeps = {
    uuid: randomUUID,
    spawner: probeSpawner(t),
    bus: createDomainBus(),
    redactor: secrets.redactor,
    db: t.db,
    feed: t.feed,
    ids: t.ids,
    clock: t.clock,
    events,
    settings: createSettingsRepository(t),
    secrets: secrets.store,
    rowMac: secrets.rowMac,
    grants: secrets.paths,
    terminals: { spawnForSignIn: terminal },
    dataDir: t.dir,
    workspaceFolder: () => join(dir.path, 'work'),
    platform: process.platform,
    env: source,
    shell: join(dir.path, 'isolated-shell'),
    agentCredential: () => null,
    enforcement: () => ({ enforcement: [], fullAccess: { unenforced: [], ackRequired: false } }),
  };
  mkdirSync(deps.workspaceFolder());

  return { deps, secrets };
}

export function probeSpawner(t: Parameters<typeof fixture>[0]) {
  return createProcesses({ ...t, bootId: t.ids.ulid(), envPolicy: runtimeEnvironment }).spawner;
}
