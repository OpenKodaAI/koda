import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CreationForm } from '@koda/contracts/entities/agent';
import { LocaleSchema } from '@koda/contracts/entities/settings';
import type { Principal } from '@koda/contracts/principal';
import {
  MIGRATIONS,
  createChangeFeed,
  createEventStore,
  createSettingsRepository,
  openDb,
  runMigrations,
} from '../db';
import { tempDir, testKernel } from '../kernel/testing';
import { createAgents } from './agents';
import { noGrants, noSkills, settingsOverDb, unknownModels } from './defaults';
import { nodeAgentFs } from './node-fs';
import type {
  AgentConversations,
  AgentsService,
  AgentBudgets,
  CallContext,
  IntegrationGrants,
  ModelCatalog,
  RunControl,
  ToolGrant,
} from './ports';

/**
 * Test-only harness of the agents module: a migrated temp database, a temp home directory, the
 * fake kernel and recording fakes of the ports it needs. Reached only from `*.test.ts`.
 */

export const LOCAL: CallContext = { principal: 'local-desktop', clientId: 'window-1' };
export const DEVICE: CallContext = {
  principal: 'device:dev_01JF0000000000000000000000',
  clientId: 'phone',
};
export const PROVIDER = 'prv_01JF0000000000000000000000';

/** A form that passes §5.1 (given a free name). */
export function validForm(overrides: Partial<CreationForm> = {}): CreationForm {
  return {
    templateId: null,
    name: 'Rune',
    role: 'Engineer',
    description: 'Writes code.',
    mascot: { seed: 'rune', shape: 'circle', hue: 'moss', accessory: 'none' },
    providerId: PROVIDER,
    modelId: 'model-a',
    effort: 'medium',
    instructions: 'You write small, well-tested changes.',
    tools: [],
    skills: [],
    disabledSkills: [],
    knowledge: [],
    ...overrides,
  };
}

/** DMs opened per agent (idempotent, like L06 `openDm`), and deleted ones. */
export function fakeConversations() {
  const dms = new Map<string, string>();
  const deleted: string[] = [];
  let n = 0;
  const port: AgentConversations = {
    openDm(agentId: string, _principal: Principal) {
      let id = dms.get(agentId);
      if (!id) {
        n += 1;
        id = `cnv_01JF00000000000000000000${String(n).padStart(2, '0')}`;
        dms.set(agentId, id);
      }
      return { conversationId: id };
    },
    deleteDms(agentId: string) {
      dms.delete(agentId);
      deleted.push(agentId);
    },
    renamed: () => undefined,
  };
  return { port, dms, deleted };
}

/** Grants kept in memory, so tests can see what a create stored. */
export function memoryGrants(): IntegrationGrants & { stored: Map<string, ToolGrant[]> } {
  const stored = new Map<string, ToolGrant[]>();
  return {
    stored,
    list: (id) => stored.get(id) ?? [],
    plan(id, grants) {
      return {
        changes: [],
        prepare: async () => null,
        apply() {
          const next = new Map((stored.get(id) ?? []).map((g) => [g.integrationId, g]));
          for (const g of grants) next.set(g.integrationId, g);
          stored.set(id, [...next.values()]);
        },
      };
    },
  };
}

type Awaitable<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never;
};

function awaited(service: AgentsService): Awaitable<AgentsService> {
  const out: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const [key, fn] of Object.entries(service) as [string, (...a: unknown[]) => unknown][]) {
    out[key] = async (...args) => fn(...args);
  }
  // Built from every member of `service`, each wrapped in an async function.
  return out as unknown as Awaitable<AgentsService>;
}

export interface HarnessOptions {
  catalog?: ModelCatalog;
  grants?: IntegrationGrants;
  /** Real paths trusted as folders (L03 §5.13). */
  trusted?: Set<string>;
  /** `process.platform` the folder rules assume (case folding on darwin and win32). */
  platform?: string;
}

export function agentsHarness(options: HarnessOptions = {}) {
  const dir = tempDir('koda-agents-');
  const dataDir = join(dir.path, 'data');
  const home = join(dir.path, 'home');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  const kernel = testKernel();
  const file = join(dataDir, 'koda.db');
  const db = openDb(file, kernel);
  runMigrations(db, {
    migrations: MIGRATIONS,
    appVersion: 'test',
    clock: kernel.clock,
    logger: kernel.logger,
    backupDir: dataDir,
    dbFile: file,
  });
  const feed = createChangeFeed({ db, clock: kernel.clock, bus: kernel.bus });
  const events = createEventStore({ db, clock: kernel.clock, ids: kernel.ids });
  const rawSettings = createSettingsRepository({ db, feed, clock: kernel.clock });
  const conversations = fakeConversations();
  const activeRuns = new Map<string, number>();
  const cancelled: string[] = [];
  const runs: RunControl = {
    activeRuns: (id) => activeRuns.get(id) ?? 0,
    cancelRuns(id) {
      cancelled.push(id);
      activeRuns.delete(id);
    },
  };
  const trusted = options.trusted ?? new Set<string>();
  const deps = {
    db,
    feed,
    events,
    clock: kernel.clock,
    ids: kernel.ids,
    logger: kernel.logger,
    dataDir,
    // This machine's platform by default: the folder rules read this file system (L10 §5.5).
    fs: nodeAgentFs(() => Promise.resolve(home), options.platform ?? process.platform),
    settings: settingsOverDb({
      db,
      feed,
      settings: rawSettings,
      clock: kernel.clock,
      // The fake L26: a stored row, else `en` (no pinned first-run locale in this harness).
      agentLocale: () => LocaleSchema.catch('en').parse(rawSettings.get('agentLocale')),
    }),
    conversations: conversations.port,
    runs,
    catalog: options.catalog ?? unknownModels,
    trust: {
      isTrusted: (path: string) => trusted.has(path),
      configFiles: () => ['AGENTS.md', '.mcp.json'],
    },
    skills: noSkills,
    budgets: {
      copyAgentDay: async (_id, companion) => (_target, tx) => {
        companion?.apply(tx, null);
        return null;
      },
    } satisfies AgentBudgets,
    grants: options.grants ?? noGrants,
  };
  const agents = createAgents(deps);
  return {
    /** The facade with every method awaited (the real one may answer synchronously). */
    service: awaited(agents.service),
    ...kernel,
    db,
    feed,
    settings: rawSettings,
    agents,
    deps,
    home,
    dataDir,
    dms: conversations.dms,
    deletedDms: conversations.deleted,
    activeRuns,
    cancelled,
    trusted,
    /** A fresh module over the same database (a Core restart). */
    restart: () => createAgents(deps),
    close() {
      db.close();
      dir.cleanup();
    },
  };
}

export type AgentsHarness = ReturnType<typeof agentsHarness>;
