import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { beforeEach } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import type { FakeProviderServer } from '../fake-provider-http';
import { headlessScenario } from './headless-scenario';
import { CORE_CLI, ROOT } from './real-core';
import { MOCK_MODEL, connectFakeModel, seedTeam, type ContractModel } from './seed';
import { validatingClient, type ObservedCall } from './validating-client';

type OfferedFile = { name: string; bytes: Uint8Array };
interface VirtualFiles {
  offer(...items: (OfferedFile | { name: string; files: OfferedFile[] })[]): void;
  output(agentId: string, path: string, bytes: Uint8Array): void;
}

/** One backend of the contract suite (L28 §5.4), behind the validating client. */
export interface ContractBackend {
  name: 'mock' | 'real';
  client: KodaClient;
  calls: ObservedCall[];
  /**
   * The connection and model agent forms name: the mock's fixture, or on a real `team` backend a
   * fake Ollama model synced through public procedures (a `fresh` real Core holds none).
   */
  model?: ContractModel;
  /** The real Core's home directory: a temp folder, never the user's (`~/Koda` lives in it). */
  home?: string;
  /** The real Core's data dir (read-only checks of its database, e.g. the usage ledger). */
  dataDir?: string;
  /**
   * The fake provider server the real Core's test build reaches for every brand
   * (`KODA_TEST_PROVIDER_BASE`, L28 §5.3); the mock leg makes no network calls.
   */
  provider?: FakeProviderServer;
  files?: VirtualFiles;
  reconnect?(): Promise<KodaClient>;
  close(): Promise<void>;
}

/**
 * `fresh`: the backend as it starts (the mock's default fixtures, or an empty real Core).
 * `empty`: a backend with nothing in it on both legs: the mock's `?seed=empty` (which equals a
 * fresh real Core, M2 breakdown §3 R-a) or an empty real Core. Suites that assert a fresh
 * install's state (the seeded provider rows, empty defaults) use it.
 * `team`: an empty backend seeded with the onboarding starter team through public procedures
 * (`seed.ts`), so both legs start from the same state (L28 §5.4).
 */
export type BackendState = 'fresh' | 'empty' | 'team';

export type TransportFactory = (
  state?: BackendState,
  options?: { project: boolean },
) => Promise<ContractBackend>;

/** Keep per-case launch and seeding out of the time budget for the observed behaviour. */
export function freshTeam(factory: TransportFactory) {
  let current: ContractBackend | undefined;
  beforeEach(async () => {
    const backend = await factory('team');
    current = backend;
    return async () => {
      current = undefined;
      await backend.close();
    };
  });
  return (): ContractBackend => {
    if (!current) throw new Error('the team backend did not start');
    return current;
  };
}

/** What the suites need from `services/mock-core` (declared here: its source is renderer code). */
interface MockCoreModule {
  createMockCore(options: { params: URLSearchParams }): {
    client: KodaClient;
    dispose(): void;
    state: { files: VirtualFiles };
    connect(): KodaClient;
  };
  MOCK_IMPLEMENTED: Record<string, string>;
  MOCK_SETTING_DEFAULTS: Record<string, { scope: string; default: unknown }>;
  MOCK_SETTINGS_ENV: Record<string, unknown>;
  MOCK_SETTINGS_REGISTRY_VERSION: number;
  KODA_MOCK_CORE_SENTINEL: string;
}

/**
 * Loads the mock Core module. The path is computed so `tsconfig.core.json`, which covers `test/`,
 * does not type-check renderer code (it uses the `@/` alias of the web config).
 */
export async function loadMockCore(): Promise<MockCoreModule> {
  const path = resolve(ROOT, 'src/renderer/src/services/mock-core/index.ts');
  return (await import(/* @vite-ignore */ path)) as MockCoreModule;
}

/** (a) The in-memory mock Core of the web build, frozen clock; empty when seeded by the suite. */
export const mockTransport: TransportFactory = (state) => mockWithout('', state);

/** The same with a state left out (`?skip=`), which only a build with the test hooks can. */
export async function mockWithout(
  skip: string,
  state: BackendState = 'fresh',
): Promise<ContractBackend> {
  const mock = await loadMockCore();
  const params = new URLSearchParams(state === 'fresh' ? 'live=off' : 'live=off&seed=empty');
  if (skip) params.set('skip', skip);
  const core = mock.createMockCore({ params });
  const { client, calls } = validatingClient(core.client, 'mock');
  if (state === 'team') await seedTeam(client);
  return {
    name: 'mock',
    client,
    calls,
    model: MOCK_MODEL,
    files: core.state.files,
    reconnect: async () => validatingClient(core.connect(), 'mock').client,
    close: () => {
      core.dispose();
      return Promise.resolve();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// (b) A real Core in a temp data dir, over the dev-attach WebSocket (L01 §5.13, L28 §5.1).

/**
 * The real leg runs with `KODA_CONTRACT_REAL=1` (`pnpm test:contract:real`, the `contract-real`
 * Vitest project), and then requires the headless Core test build (`out/main/core-cli.js`): a missing
 * build fails the suite rather than skipping the leg. The first message is the token as a text
 * frame.
 */
export const REAL_CORE_LEG = process.env['KODA_CONTRACT_REAL'] === '1';
if (REAL_CORE_LEG && !existsSync(CORE_CLI)) {
  throw new Error(
    `KODA_CONTRACT_REAL=1 needs ${CORE_CLI}: run \`pnpm test:contract:real\` (it builds with --mode test)`,
  );
}

/**
 * The spawned Core gets a temp data dir and a temp home (`HOME`, `USERPROFILE`), both under one
 * root removed on close: agent folders default to `<home>/Koda/agents` (L10 §5.5), and a contract
 * run must never write there under the real home. The Core is the test build
 * (`pnpm test:contract:real` builds with `--mode test`), so `KODA_TEST_PROVIDER_BASE` points every
 * brand, models.dev and local discovery at a fake provider server started for this backend.
 */
export const realTransport: TransportFactory = async (state = 'fresh', options) => {
  const scenario = await headlessScenario();
  const {
    provider,
    dirs: { home, dataDir },
  } = scenario;
  try {
    if (options?.project) {
      const { project } = await import('./m6-real');
      await project(await realpath(home), scenario.dirs.temp, 'sha1');
    }
    const core = await scenario.start(undefined, options?.project);
    const { client, calls } = core;
    if (state === 'team') await seedTeam(client);
    const model = state === 'team' ? await connectFakeModel(client, provider.url) : undefined;
    return {
      name: 'real',
      client,
      calls,
      ...(model === undefined ? {} : { model }),
      home,
      dataDir,
      provider,
      reconnect: async () => {
        core.drop();
        return (await core.connect()).client;
      },
      close: scenario.close,
    };
  } catch (error) {
    await scenario.close();
    throw error;
  }
};

/** The legs a suite runs: the mock always, the real Core when available. */
export const LEGS: { name: 'mock' | 'real'; factory: TransportFactory; enabled: boolean }[] = [
  { name: 'mock', factory: mockTransport, enabled: true },
  { name: 'real', factory: realTransport, enabled: REAL_CORE_LEG },
];
