import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/websocket';
import { expect } from '@playwright/test';
import WebSocket from 'ws';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  TEST_TLS,
  defaultRoutes,
  startFakeProviderServer,
  type FakeReply,
} from '../../test/fake-provider-http';
import { connectFakeModel } from '../../test/contract/seed';
import { agentForm } from './model';

/** The headless Core of a test build, and the person at its computer: a client of dev attach. */

const PASSPHRASE = 'correct horse battery staple';
const CORE_CLI = resolve(import.meta.dirname, '../../out/main/core-cli.js');
const PRELOAD = resolve(import.meta.dirname, 'this-computer.mjs');

async function attach(port: number, token: string): Promise<{ client: KodaClient; end(): void }> {
  const socket = new WebSocket(`ws://127.0.0.1:${port.toString()}/rpc`, {
    headers: { Origin: 'http://localhost:5173' },
  });
  await once(socket, 'open');
  socket.send(token);
  const link = new RPCLink({ websocket: socket as unknown as globalThis.WebSocket });
  const client = createORPCClient(link) as KodaClient;
  await client.system.ping({});
  return { client, end: () => socket.close() };
}

export interface RunningCore {
  client: KodaClient;
  stop(): Promise<void>;
}

/** A step that never ends would stop the whole test without a word about where. */
async function within(ms: number, step: Promise<void>, why: () => string) {
  const over = new AbortController();
  await Promise.race([
    step,
    setTimeout(ms, undefined, { signal: over.signal }).then(() => Promise.reject(new Error(why()))),
  ]).finally(() => over.abort());
}

/** A place on the disk that outlives a restart of its Core. */
export async function createHome(pushPort = 9) {
  const root = await mkdtemp(join(tmpdir(), 'koda-pwa-'));
  const dirs = { data: join(root, 'data'), home: join(root, 'home'), temp: join(root, 'temp') };
  for (const dir of Object.values(dirs)) await mkdir(dir);
  await writeFile(join(dirs.data, '.koda-dev'), '');
  const ca = join(root, 'ca.pem');
  await writeFile(ca, TEST_TLS.cert);

  // Run steps take these in order. Every other call of a model gets the answer of the server.
  const replies: FakeReply[] = [];
  const provider = await startFakeProviderServer([
    ({ method, path, body }) =>
      method === 'POST' && path.endsWith('/chat/completions') && body.includes('"tools"')
        ? replies.shift()
        : undefined,
    ...defaultRoutes,
  ]);
  let running: RunningCore | undefined;
  let before = '';

  async function start(buildId = 'dev'): Promise<RunningCore> {
    const child = spawn(
      process.execPath,
      [
        ...['--import', PRELOAD, CORE_CLI, 'serve', '--data-dir', dirs.data],
        ...['--listen', '127.0.0.1:0', '--dev-attach', '--build-id', buildId],
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env['PATH'] ?? '',
          ...{ HOME: dirs.home, USERPROFILE: dirs.home },
          ...{ TMPDIR: dirs.temp, TEMP: dirs.temp, TMP: dirs.temp },
          NODE_EXTRA_CA_CERTS: ca,
          KODA_TEST_PROVIDER_BASE: provider.url,
          KODA_TEST_HOOKS: '1',
          KODA_E2E_HOST: TEST_TLS.host,
          KODA_E2E_PUSH_PORT: pushPort.toString(),
        },
      },
    );
    let said = '';
    for (const pipe of [child.stdout, child.stderr])
      pipe.on('data', (part: Buffer) => (said = (said + part.toString()).slice(-4_000)));
    // Its pipes close with it. One that stays open belongs to a program that the Core left behind.
    const exited = new Promise<void>((done) => child.once('exit', () => done()));
    const closed = new Promise<void>((done) => child.once('close', () => done()));
    let found: { port: number; token: string } | undefined;
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null) throw new Error(`the Core ended: ${said}`);
          const lock = await readFile(join(dirs.data, 'koda.lock.json'), 'utf8').catch(() => '');
          const token = await readFile(join(dirs.data, 'dev-attach.token'), 'utf8').catch(() => '');
          const port = /"port":\s*(\d+)/.exec(lock)?.[1];
          if (
            lock.includes(`"pid":${String(child.pid)}`) ||
            lock.includes(`"pid": ${String(child.pid)}`)
          )
            // prettier-ignore
            if (port && token.length === 64 && token !== before) found = { port: Number(port), token };
          return found !== undefined;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    if (!found) throw new Error('unreachable');
    before = found.token;
    const { client, end } = await attach(found.port, found.token);
    running = {
      client,
      async stop() {
        end();
        child.kill('SIGTERM');
        await within(15_000, exited, () => `the Core did not end: ${said}`);
        await within(5_000, closed, () => `a program outlived the Core: ${said}`);
        running = undefined;
      },
    };
    return running;
  }

  return {
    ...{ root, dirs, provider, replies, start },
    /** After a restart, as the person does it. */
    unlock: (client: KodaClient) => client.vault.unlock({ passphrase: PASSPHRASE }),
    /** The first start: a vault, the fake model and one agent with a conversation. */
    async first() {
      const core = await start();
      const { client } = core;
      await client.vault.setup({ method: 'passphrase', passphrase: PASSPHRASE });
      const model = await connectFakeModel(client, provider.url);
      const { value: agent } = await client.agents.create({ form: agentForm(model) });
      const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
      return { ...core, agent, conversationId: dm.id };
    },
    async close() {
      await running?.stop();
      await provider.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
export type Home = Awaited<ReturnType<typeof createHome>>;
