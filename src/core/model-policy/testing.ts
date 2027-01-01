import type { ModelRuntime, ModelTier } from '@koda/contracts/entities/model';
import type { UsageSource } from '@koda/contracts/entities/usage';
import { join } from 'node:path';
import { MIGRATIONS, createChangeFeed, createEventStore, openDb, runMigrations } from '../db';
import { tempDir, testKernel } from '../kernel/testing';
import { createModelPolicy } from './policy';
import type {
  AgentModelRef,
  AgentModelRefs,
  DirectoryConnection,
  DirectoryCredential,
  DirectoryModel,
  PolicyDirectory,
} from './ports';

/**
 * Test-only harness of model-policy (reached only from this module's `*.test.ts`): a migrated temp
 * database, a fake `ProviderDirectory` (package B) and fake agent model references.
 */

export const OPENAI = 'prv_01JF000000000000000000000A';
export const OLLAMA = 'prv_01JF000000000000000000000B';
export const ANTHROPIC = 'prv_01JF000000000000000000000C';

export const model = (connectionId: string, slug: string) => `${connectionId}:${slug}`;

export interface FakeDirectory extends PolicyDirectory {
  addConnection(
    id: string,
    opts?: { status?: DirectoryConnection['status']; source?: UsageSource | null },
  ): void;
  addCredential(id: string, connectionId: string, source: UsageSource, isDefault?: boolean): void;
  addModel(
    connectionId: string,
    slug: string,
    opts?: Partial<Omit<DirectoryModel, 'id' | 'connectionId'>>,
  ): string;
  setStatus(connectionId: string, status: DirectoryConnection['status']): void;
  patchModel(id: string, patch: Partial<DirectoryModel>): void;
  removeConnection(id: string): void;
}

const copy = <T extends object>(value: T | undefined): T | undefined =>
  value === undefined ? undefined : { ...value };

export function fakeDirectory(): FakeDirectory {
  const connections = new Map<string, DirectoryConnection>();
  const credentials = new Map<string, DirectoryCredential>();
  const models = new Map<string, DirectoryModel>();
  return {
    // Fresh objects per read, as the real adapter (`policyDirectoryOf`) builds them: nothing may
    // rely on two reads of one row being the same object.
    connections: () => [...connections.values()].map((c) => ({ ...c })),
    connection: (id) => copy(connections.get(id)),
    model: (id) => copy(models.get(id)),
    models: (connectionId) =>
      [...models.values()].filter((m) => m.connectionId === connectionId).map((m) => ({ ...m })),
    credential: (id) => copy(credentials.get(id)),
    addConnection(id, opts = {}) {
      connections.set(id, {
        id,
        status: opts.status ?? 'connected',
        defaultCredentialId: null,
        source: opts.source === undefined ? 'api' : opts.source,
      });
    },
    addCredential(id, connectionId, source, isDefault = false) {
      credentials.set(id, { id, connectionId, source, status: 'ok' });
      const connection = connections.get(connectionId);
      if (connection && isDefault) {
        connections.set(connectionId, { ...connection, defaultCredentialId: id, source });
      }
    },
    addModel(connectionId, slug, opts = {}) {
      const id = model(connectionId, slug);
      models.set(id, {
        id,
        connectionId,
        kind: 'chat',
        tier: 'flagship' satisfies ModelTier,
        runtime: 'native' satisfies ModelRuntime,
        enabled: true,
        available: true,
        ...opts,
      });
      return id;
    },
    setStatus(connectionId, status) {
      const connection = connections.get(connectionId);
      if (connection) connections.set(connectionId, { ...connection, status });
    },
    patchModel(id, patch) {
      const found = models.get(id);
      if (found) models.set(id, { ...found, ...patch });
    },
    removeConnection(id) {
      connections.delete(id);
      for (const [key, m] of models) if (m.connectionId === id) models.delete(key);
    },
  };
}

export interface FakeAgents extends AgentModelRefs {
  add(ref: Partial<AgentModelRef> & { id: string }): void;
}

export function fakeAgents(): FakeAgents {
  const rows = new Map<string, AgentModelRef>();
  return {
    get: (id) => rows.get(id),
    referencing: (modelId) =>
      [...rows.values()].filter((r) => r.modelId === modelId || r.fallbackModelId === modelId),
    add(ref) {
      rows.set(ref.id, {
        name: ref.id,
        providerId: null,
        modelId: null,
        credentialId: null,
        fallbackModelId: null,
        fallbackAllowCrossing: false,
        ...ref,
      });
    },
  };
}

/** A migrated database in a temp dir with the fake kernel (as `db/testing`'s, which only tests reach). */
function migratedDb() {
  const dir = tempDir('koda-model-policy-');
  const kernel = testKernel();
  const file = join(dir.path, 'koda.db');
  const db = openDb(file, kernel);
  runMigrations(db, {
    migrations: MIGRATIONS,
    appVersion: 'test',
    clock: kernel.clock,
    logger: kernel.logger,
    backupDir: dir.path,
    dbFile: file,
  });
  const feed = createChangeFeed({ db, clock: kernel.clock, bus: kernel.bus });
  return {
    ...kernel,
    db,
    feed,
    close() {
      db.close();
      dir.cleanup();
    },
  };
}

/** model-policy over a migrated temp database, a fake directory (or none) and fake agents. */
export function policyHarness(opts: { noDirectory?: boolean } = {}) {
  const t = migratedDb();
  const dir = fakeDirectory();
  const agents = fakeAgents();
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  const module = createModelPolicy({
    db: t.db,
    feed: t.feed,
    events,
    clock: t.clock,
    directory: opts.noDirectory ? null : dir,
    agents,
  });
  /** The persisted `provider.defaults_changed` payloads, oldest first. */
  const changes = () =>
    (
      t.db.conn
        .prepare("select payload from events where name = 'provider.defaults_changed' order by seq")
        .pluck()
        .all() as string[]
    ).map((p) => JSON.parse(p) as Record<string, unknown>);
  return { ...t, dir, agents, module, changes };
}

export type PolicyHarness = ReturnType<typeof policyHarness>;
