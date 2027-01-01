import { setImmediate as tick } from 'node:timers/promises';
import { inProcessScenario } from '../../../test/canaries';
import { tableForm } from '../../../test/fixtures/agent-validation-table';
import { createInProcessClient } from './client';
import { Buffer } from 'node:buffer';
import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';
import { KodaError, type CoreConfig } from '../kernel';
import { tempDir, testKernel } from '../kernel/testing';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  abandonCore,
  openCore,
  openCoreWithRestore,
  type Core,
  type CoreOverrides,
  type CorePorts,
} from './compose';
import type { GitConfig, HostBridge, KeyWrapper, OsUser, OsUserInfo } from './ports';

/** Test-only helpers (reached only from `*.test.ts`, eslint boundaries). */

/** Module tests drive a test Core through the real interceptor (boundaries allow only this file). */
export { createInProcessClient };

export interface TestCoreOptions extends CoreOverrides {
  /** Replaces individual host ports (`hostBridge`, `keyWrapper`, `gitConfig`, `osUser`, …). */
  ports?: Partial<CorePorts>;
  /** Start of the fake clock (UTC ms); a reopened data dir usually needs a later one. */
  clockStart?: number;
}

/** A loopback port with no listener (TCP discard): every provider request is refused at once. */
export const CLOSED_PROVIDER_BASE = 'http://127.0.0.1:9';

/**
 * Opens a real Core on a temp data dir with the fake kernel and `fakeOsUser`. `options.facades`
 * replace the stub routes of modules that have not landed; `options.guards` the M1 RPC guards.
 */
export function openTestCore(
  overrides: Partial<CoreConfig> = {},
  dataDir?: string,
  options: TestCoreOptions = {},
) {
  const { config, ports, opened, failed } = prepareTestCore(overrides, dataDir, options);
  try {
    return opened(openCore(config, ports, options));
  } catch (error) {
    return failed(error);
  }
}

export async function openTestCoreWithRestore(
  overrides: Partial<CoreConfig>,
  dataDir: string,
  options: TestCoreOptions,
) {
  const { config, ports, opened, failed } = prepareTestCore(overrides, dataDir, options);
  try {
    return opened(await openCoreWithRestore(config, ports, options));
  } catch (error) {
    return failed(error);
  }
}

function prepareTestCore(
  overrides: Partial<CoreConfig>,
  dataDir: string | undefined,
  options: TestCoreOptions,
) {
  const dir = dataDir ? undefined : tempDir();
  const kernel = testKernel(options.clockStart);
  const config: CoreConfig = {
    flavour: 'headless',
    dataDir: dataDir ?? dir?.path ?? '',
    coreEpoch: 1,
    appVersion: '9.9.9-test',
    safeMode: false,
    logLevel: 'debug',
    ...overrides,
  };
  const ports: CorePorts = {
    ...kernel,
    runtime: { platform: 'linux', node: '22.0.0' },
    freeDiskBytes: () => undefined,
    osUser: fakeOsUser(),
    // Every vendor and the boot discovery probe point at a loopback port nobody listens on, so
    // a test Core never reaches a local server of the machine it runs on. Tests that call a
    // provider pass the fake provider server's URL (`test/fake-provider-http`).
    network: { testProviderBase: CLOSED_PROVIDER_BASE },
    ...options.ports,
  };
  const scenario = inProcessScenario(config.dataDir, kernel.sink.records);
  function failed(error: unknown): never {
    scenario.release();
    dir?.cleanup();
    throw error;
  }
  return { config, ports, opened, failed };
  function opened(core: Core) {
    const close = core.close;
    core.close = () => {
      try {
        close();
      } finally {
        scenario.finish();
      }
    };
    return {
      ...kernel,
      passphrase: scenario.passphrase,
      core,
      dataDir: config.dataDir,
      close() {
        try {
          core.close();
        } finally {
          dir?.cleanup();
        }
      },
      /** Dies like a killed process: no clean-shutdown mark, lock released, temp dir kept. */
      crash() {
        try {
          abandonCore(core);
        } finally {
          scenario.finish();
        }
      },
    };
  }
}

type BridgeHandlers = {
  [M in CoreToMainMethod]?: (params: BridgeParams<M>) => BridgeResult<M> | Promise<BridgeResult<M>>;
};

export interface FakeHostBridge extends HostBridge {
  /** Every call, in order. */
  readonly calls: { method: CoreToMainMethod; params: unknown }[];
}

/** A HostBridge answering from `handlers`; a method without one fails `core.no_host`. */
export function fakeHostBridge(handlers: BridgeHandlers = {}): FakeHostBridge {
  const calls: FakeHostBridge['calls'] = [];
  return {
    calls,
    async call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>) {
      calls.push({ method, params });
      const handler = handlers[method] as
        ((params: BridgeParams<M>) => BridgeResult<M> | Promise<BridgeResult<M>>) | undefined;
      if (!handler) throw new KodaError('core.no_host', { detail: method });
      return handler(params);
    },
  };
}

const WRAP_PREFIX = 'koda-test-wrap:';

/**
 * A deterministic, reversible key wrapper (no OS keyring in CI). Not secret: the wrap is the key
 * with a marker. `unwrap` of anything else fails `vault.unreadable`, like a foreign keychain.
 */
export function testKeyWrapper(
  backend: { backend: string; asyncAvailable: boolean } = {
    backend: 'test',
    asyncAvailable: true,
  },
): KeyWrapper {
  return {
    backend: () => Promise.resolve(backend),
    wrap: (key) => Promise.resolve(Buffer.from(WRAP_PREFIX + key).toString('base64')),
    unwrap(wrapped) {
      const text = Buffer.from(wrapped, 'base64').toString();
      if (!text.startsWith(WRAP_PREFIX)) {
        return Promise.reject(new KodaError('vault.unreadable'));
      }
      return Promise.resolve(text.slice(WRAP_PREFIX.length));
    },
  };
}

/** `git config --global` with the given values (both unset by default). */
export function fakeGitConfig(
  user: { name?: string | null; email?: string | null } = {},
): GitConfig {
  return {
    globalUser: () => Promise.resolve({ name: user.name ?? null, email: user.email ?? null }),
  };
}

/** The OS account `ada` (full name unknown) with home `/home/ada`, or the given values. */
export function fakeOsUser(info: Partial<OsUserInfo> = {}): OsUser {
  const value: OsUserInfo = { username: 'ada', fullName: null, homeDir: '/home/ada', ...info };
  return {
    homeDir: value.homeDir,
    username: value.username,
    info: () => Promise.resolve(value),
  };
}

/**
 * For a test of one exact window. The tools of a page load up front in a large window and wait
 * behind `tool_search` in a small one (L08 §5.8), which moves the prefix between two sizes.
 */
export async function withoutComputerUse(client: KodaClient): Promise<void> {
  await client.settings.set({ key: 'computer.browser.enabled', value: false });
  await client.settings.set({ key: 'computer.desktop.enabled', value: false });
}

/**
 * Connects a local Ollama connection served by the fake provider server at `baseUrl`, through
 * public procedures only: add the connection and its `local` credential, test it, sync. The first
 * sync of a local connection enables its models (L04 §5.4 step 4), so the result's models are
 * enabled, available and on a `connected` connection.
 */
export async function connectFakeOllama(
  client: KodaClient,
  baseUrl: string,
  name = 'Fake Ollama',
): Promise<{ providerId: string; modelId: string; modelIds: string[] }> {
  const p = client.providers;
  const connection = (await p.addConnection({ kind: 'local', brand: 'ollama', name, baseUrl }))
    .value;
  const credential = (
    await p.addCredential({ connectionId: connection.id, kind: 'local', label: 'Local' })
  ).value;
  const tested = (await p.test({ credentialId: credential.id })).value;
  if (!tested.ok)
    throw new KodaError('core.internal', { detail: `test failed: ${tested.error.code}` });
  await p.syncModels({ connectionId: connection.id });
  const models = await p.models({ connectionId: connection.id, kind: 'chat', enabledOnly: true });
  const first = models[0];
  if (!first) throw new KodaError('core.internal', { detail: 'the fake server listed no model' });
  return { providerId: connection.id, modelId: first.id, modelIds: models.map((m) => m.id) };
}

/** Chat through the real scheduler, native runtime, SDK and ledger over a loopback fixture. */
export async function openChatTest(
  url: string,
  turns: object[],
  registerCleanup: (cleanup: () => void) => void,
) {
  const home = tempDir('koda-routing-home-');
  const t = openTestCore({}, undefined, {
    ports: {
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: url },
    },
  });
  registerCleanup(() => {
    t.close();
    home.cleanup();
  });
  const client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
  const primary = await connectFakeOllama(client, url);
  await client.test.fakeModel.load({ connectionId: primary.providerId, script: { turns } });
  const form = tableForm(primary.providerId, { modelId: primary.modelId });
  const agent = (await client.agents.create({ form })).value;
  const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
  const db = t.core.db.conn;
  const clock = t.clock;
  const ledger = (runId: string) =>
    db
      .prepare("select * from usage_events where run_id = ? and purpose = 'chat' order by rowid")
      .all(runId);
  const row = (runId: string) => db.prepare('select * from runs where id = ?').get(runId);
  const send = async (unattended = false) => {
    // The scheduler runs synchronously in send. Model an automation before it reads the row.
    if (unattended) {
      t.core.db.write((tx) =>
        tx.conn.exec(`create temp trigger unattended_chat after insert on runs
        begin update runs set unattended = 1, trigger = 'automation' where id = NEW.id; end`),
      );
    }
    const sent = await client.sessions.send({
      conversationId: dm.id,
      text: 'hello',
      uploadIds: [],
      delivery: 'queue',
    });
    if (unattended) t.core.db.write((tx) => tx.conn.exec('drop trigger temp.unattended_chat'));
    clock.advance(0);
    await tick();
    return sent.value.runId;
  };
  const primaryRow = (await client.providers.list({})).find((p) => p.id === primary.providerId);
  const credential = primaryRow?.credentials.find((c) => c.isDefault);
  if (!credential) throw new Error('Missing local credential');
  const second = async () => {
    const other = (
      await client.providers.addCredential({
        connectionId: primary.providerId,
        kind: 'local',
        label: 'Extra',
      })
    ).value;
    if (!(await client.providers.test({ credentialId: other.id })).value.ok)
      throw new Error('Credential not ready');
    return other;
  };
  async function agentFallback(modelId: string, allowCrossing = true) {
    await client.agents.update({
      id: agent.id,
      rev: agent.rev,
      patch: { fallbackModelId: modelId, fallbackAllowCrossing: allowCrossing },
    });
  }

  async function local(name: string, turns: object[]) {
    const next = await connectFakeOllama(client, url, name);
    await client.test.fakeModel.load({ connectionId: next.providerId, script: { turns } });
    return next;
  }

  return {
    client,
    local,
    agentFallback,
    conversationId: dm.id,
    url,
    agent,
    primary,
    db,
    clock,
    ledger,
    row,
    send,
    credential,
    second,
    write: t.core.db.write,
  };
}
