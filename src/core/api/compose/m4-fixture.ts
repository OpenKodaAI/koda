import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished } from 'vitest';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { KodaClient } from '@koda/contracts/rpc';
import { assertCanaryFree, makeCanary, type CanaryScenario } from '../../../../test/canaries';
import { keyForm } from '../../../../test/contract/key-form';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { assertLedger, assertNoneListed, programsOf } from '../../../../test/invariants';
import type { CoreConfig } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeGitConfig,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  openTestCoreWithRestore,
  testKeyWrapper,
} from '../testing';
import { terminalRun } from './testing-run';
import { BOOT_STABLE_AFTER_MS, type CoreOverrides, type CorePorts } from './types';

/** The shared Windows runners stand still for more than ten seconds now and then. */
export const POLL = { timeout: process.env['CI'] ? 25_000 : 15_000 };

export const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export async function upload(client: KodaClient, name: string, bytes: Buffer, waveform?: number[]) {
  const sha256 = digest(bytes);
  const meta = waveform ? { waveform } : undefined;
  const {
    value: { uploadId, chunkBytes },
  } = await client.uploads.begin({ name, size: bytes.length, sha256, meta });
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    const chunk = bytes.subarray(offset, offset + chunkBytes);
    const result = await client.uploads.append({
      uploadId,
      offset,
      bytes: chunk.toString('base64'),
    });
    expect(result.value.received).toBe(offset + chunk.length);
  }
  return (await client.uploads.commit({ uploadId, sha256 })).value;
}

export const turn = (stream: object[]) => ({ stream, usage: { input: 120, output: 14 } });

interface LoopbackServer {
  url: string;
  requests: NonNullable<CanaryScenario['requests']>;
  close(): Promise<void>;
}

type Device = `device:${string}`;
/** What only a few tests change about the desktop. */
export interface DesktopOptions {
  resourcesDir?: string;
  /** The home folder, when a test needs its name. It is made here and removed at the end. */
  home?: string;
  /** More folders that belong to the scenario: the scan reads them, and no program stays there. */
  roots?: string[];
  egressDialer?: NonNullable<CoreOverrides['egressDialer']>;
  remote?: NonNullable<CoreOverrides['remote']>;
  /** The way of MCP servers and integrations to the network. */
  connections?: NonNullable<CoreOverrides['connections']>;
  /** What the app tells its Core when it starts it, asked again for each one. */
  config?: () => Partial<CoreConfig>;
  /** More of the outside world, made again for each Core. */
  outside?: () => Partial<CorePorts>;
}
export function desktopFixture(
  start: () => Promise<LoopbackServer>,
  paired?: Device,
  scopes: DeviceScope[] = ['read', 'chat'],
  runtimeHost?: (home: string) => NonNullable<CorePorts['runtimeHost']>,
  options?: () => DesktopOptions,
) {
  return async (seed?: number, platform?: NodeJS.Platform) =>
    desktop(await start(), seed, paired, scopes, platform, runtimeHost, options?.());
}

/** Only OS dialogs, credential storage, time and the loopback model cross the test boundary. */
async function desktop(
  server: LoopbackServer,
  seed: number | undefined,
  paired: Device | undefined,
  scopes: DeviceScope[],
  platform?: NodeJS.Platform,
  runtimeHost?: (home: string) => NonNullable<CorePorts['runtimeHost']>,
  options: DesktopOptions = {},
) {
  const { resourcesDir, egressDialer, remote, connections, config, outside: more } = options;
  onTestFinished(() => server.close());
  // What a crashed Core started may still be ending in here, and only a free event loop ends it.
  const removed = (path: string) => () =>
    rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (options.home !== undefined) mkdirSync(options.home);
  const home = options.home === undefined ? tempDir('koda-m4-home-') : { path: options.home };
  onTestFinished(removed(home.path));
  const data = tempDir('koda-m4-data-');
  onTestFinished(removed(data.path));
  // Where runs and MCP servers write; outside of the data (L02 §5.1).
  const temp = tempDir('koda-m4-tmp-');
  onTestFinished(removed(temp.path));
  const roots = [home.path, data.path, temp.path, ...(options.roots ?? [])];
  const ended = programsOf(roots);
  const dialogs = {
    files: [] as string[],
    folder: null as string | null,
    save: null as string | null,
    confirmed: false,
    /** What happens in the app while a native question is open. */
    whileAsking: undefined as (() => Promise<unknown>) | undefined,
  };
  const hostBridge = fakeHostBridge({
    'vault.anchorRead': () => ({ unsupported: true }),
    'os.pickFolder': () => ({ path: dialogs.folder }),
    'os.openPath': () => ({ ok: true }),
    'os.showItemInFolder': () => ({ ok: true }),
    'os.pickFiles': () => ({ paths: dialogs.files }),
    'os.confirm': async () => {
      await dialogs.whileAsking?.();
      return { confirmed: dialogs.confirmed };
    },
    'os.pickSave': () => ({ path: dialogs.save }),
  });
  async function boot(clockStart?: number, restore = false) {
    const outside = more?.();
    const open = restore ? openTestCoreWithRestore : openTestCore;
    const test = await open({ flavour: 'desktop', ...config?.() }, data.path, {
      storage: { osTmpDir: temp.path },
      ...(clockStart === undefined ? {} : { clockStart }),
      ...(egressDialer ? { egressDialer } : {}),
      ...(remote ? { remote } : {}),
      ...(connections ? { connections } : {}),
      ...(paired
        ? {
            guards: {
              scopes: { scopesOf: (principal) => (principal === paired ? scopes : []) },
            },
          }
        : {}),
      ports: {
        ...(platform ? { runtime: { platform, node: process.versions.node } } : {}),
        ...(runtimeHost ? { runtimeHost: runtimeHost(home.path) } : {}),
        ...(resourcesDir ? { resourcesDir } : {}),
        hostBridge,
        gitConfig: fakeGitConfig(),
        keyWrapper: testKeyWrapper(),
        osUser: fakeOsUser({ homeDir: home.path }),
        ...outside,
        network: { testProviderBase: server.url, ...outside?.network },
      },
    });
    test.core.markReady();
    for (const clientId of ['in-process', 'another-window']) {
      test.core.recordClient('connected', {
        clientId,
        kind: 'desktop',
        principal: 'local-desktop',
      });
    }
    return { ...test, client: createInProcessClient(test.core) };
  }

  let current = await boot(seed);
  const { passphrase } = current;
  const providerKey = makeCanary();
  onTestFinished(async () => {
    // The invariants of L28 §5.7, after every test of a composed Core: I1, I2 and I8.
    try {
      if (current.core.db.conn.open) await assertLedger(current.client, current.core.db.conn);
    } finally {
      try {
        await current.core.drain('quit', 15_000);
      } finally {
        current.close();
        await assertCanaryFree({
          markers: [passphrase, providerKey],
          providerKeys: [providerKey],
          roots,
          requests: server.requests,
        });
      }
    }
    assertNoneListed(join(data.path, 'koda.db'));
    await ended();
  });
  await current.client.vault.setup({ method: 'passphrase', passphrase });
  const model = await connectFakeOllama(current.client, server.url);

  const unlock = () => current.client.vault.unlock({ passphrase });
  async function restart(
    mode: boolean | 'restore' = false,
    options: { locked?: boolean; offlineMs?: number; closed?: (dataDir: string) => void } = {},
  ) {
    const crash = mode === true;
    if (!crash) current.clock.advance(BOOT_STABLE_AFTER_MS + 1_000);
    const next = current.clock.now() + 1_000 + (options.offlineMs ?? 0);
    if (crash) current.crash();
    else {
      await current.core.drain('quit', 15_000);
      current.close();
    }
    options.closed?.(data.path);
    // Only the asynchronous desktop entry runs library recovery before accepting clients.
    current = await boot(next, mode === 'restore' || options.locked === true);
    if (!options.locked) await unlock();
  }
  async function grant(path: string, kind: 'file' | 'directory' = 'file') {
    if (kind === 'file') dialogs.files = [path];
    else dialogs.folder = path;
    const { grants } = (await current.client.app.pickGrants({ kind })).value;
    expect(grants).toHaveLength(1);
    expect(grants[0]).not.toBe(path);
    return grants[0]!;
  }

  async function chat(name = 'Rune', mode: 'ask' | 'auto-edit' = 'ask', on = model) {
    const { client } = current;
    const form = tableForm(on.providerId, {
      name,
      modelId: on.modelId,
      permissions: {
        mode,
        canSendMessages: false,
        canSpendMoney: false,
        canDeleteFiles: false,
        canPublish: false,
        audience: 'only-me',
      },
    });
    const agent = (await client.agents.create({ form })).value;
    const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
    return { agent, conversationId: dm.id };
  }
  const load = (turns: object[], connectionId = model.providerId) =>
    current.client.test.fakeModel.load({ connectionId, script: { turns } });
  const calls = async (connectionId = model.providerId) =>
    (await current.client.test.fakeModel.calls({ connectionId })).calls;
  async function waitForJob(jobId: string) {
    current.clock.advance(0);
    let last;
    for await (const frame of await current.client.jobs.watch({ jobId })) {
      if (frame.type === 'snapshot') last = frame.value;
    }
    expect(last).toMatchObject({ status: 'done' });
    expect(current.core.db.conn.inTransaction).toBe(false);
  }
  async function waitForRun(runId: string, status = 'completed') {
    await expect
      .poll(() => {
        current.clock.advance(0);
        const run = current.core.db.conn
          .prepare('SELECT status, error_code AS code FROM runs WHERE id=?')
          .get(runId) as { status: string; code: string | null };
        return run.status === status || ['failed', 'cancelled', 'completed'].includes(run.status)
          ? run
          : null;
      }, POLL)
      .not.toBeNull();
    expect(
      current.core.db.conn
        .prepare('SELECT status, error_code AS code FROM runs WHERE id=?')
        .get(runId),
    ).toMatchObject({ status });
  }
  return {
    /** The temporary folder of the system, as the Core sees it. */
    temp: temp.path,
    get client() {
      return current.client;
    },
    frame(url: string, asset?: string) {
      const { hostname: token, pathname } = new URL(url);
      return current.core.hostCall('artifacts.resolveFrame', {
        token,
        entry: asset === undefined,
        path: asset ?? decodeURIComponent(pathname.slice(1)),
        clientId: 'in-process',
      });
    },
    device: (principal: Device) => createInProcessClient(current.core, principal, 'paired-window'),
    get other() {
      return createInProcessClient(current.core, 'local-desktop', 'another-window');
    },
    get core() {
      return current.core;
    },
    get db() {
      return current.core.db.conn;
    },
    get clock() {
      return current.clock;
    },
    get sink() {
      return current.sink;
    },
    home: home.path,
    dialogs,
    hostBridge,
    model,
    server,
    providerKey,
    providerForm: () => keyForm(current.client, providerKey),
    restart,
    unlock,
    grant,
    chat,
    load,
    calls,
    terminalRun(runId: string) {
      const controller = new AbortController();
      onTestFinished(() => controller.abort());
      current.clock.advance(0);
      return terminalRun(current.core, runId, controller.signal);
    },
    waitForRun,
    waitForJob,
  };
}

export type Desktop = Awaited<ReturnType<typeof desktop>>;
