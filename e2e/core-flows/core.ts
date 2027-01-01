import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as listen, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/websocket';
import { expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { createServer } from 'vite';
import WebSocket from 'ws';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeReply,
} from '../../test/fake-provider-http';
import { seedFlows, type FlowSeed } from './seed';

/**
 * One headless Core of a test build and one dev server of the app for each worker (L28 §5.1). The
 * page reaches the Core by dev attach (L01 §5.13), which serves one client at a time.
 */

/** Where `global-setup.ts` says the kept workspace is. */
export const SMALL_DIR = 'KODA_FLOWS_SMALL_DIR';
/** An empty folder of the run, where two workers find each other. */
export const MEETING_DIR = 'KODA_FLOWS_MEETING_DIR';

const ROOT = resolve(import.meta.dirname, '../..');
const CORE_CLI = join(ROOT, 'out/main/core-cli.js');

async function freePort(): Promise<number> {
  const server = listen().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

export interface FlowServer {
  origin: string;
  /** The Core that a page finds from now on. */
  serve(core: FlowCore): void;
  close(): Promise<void>;
}

/** The dev server of `pnpm dev:web`, with a port and a cache of its own. */
export async function startServer(): Promise<FlowServer> {
  const port = await freePort();
  const cacheDir = await mkdtemp(join(tmpdir(), 'koda-flows-vite-'));
  const server = await createServer({
    configFile: join(ROOT, 'vite.web.config.ts'),
    ...{ cacheDir, logLevel: 'error' },
    // The files do not change during a test, and a watcher for each worker is a lot of handles.
    server: { port, strictPort: true, hmr: false, watch: null },
  });
  await server.listen();
  return {
    origin: `http://localhost:${port.toString()}`,
    serve(core) {
      // `kodaAttach()` reads both for every page, and each worker is a process of its own.
      process.env['KODA_ATTACH_PORT'] = core.port.toString();
      process.env['KODA_DATA_DIR'] = core.dirs.data;
    },
    async close() {
      await server.close();
      await rm(cacheDir, { recursive: true, force: true });
    },
  };
}

async function attach(origin: string, port: number, token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port.toString()}/rpc`, {
    headers: { Origin: origin },
  });
  await once(socket, 'open');
  socket.send(token);
  const link = new RPCLink({ websocket: socket as unknown as globalThis.WebSocket });
  const client = createORPCClient(link) as KodaClient;
  await client.system.ping({});
  return {
    client,
    async end() {
      const closed = once(socket, 'close');
      socket.close();
      await closed;
    },
  };
}

/** A Core on a copy of `W-small`, with what the flows add to it. `faults` is `KODA_FAULTS`. */
export async function startCore({ origin }: Pick<FlowServer, 'origin'>, faults?: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'koda-flows-')));
  const dirs = { data: join(root, 'data'), home: join(root, 'home'), temp: join(root, 'temp') };
  for (const dir of Object.values(dirs)) await mkdir(dir);
  await cp(process.env[SMALL_DIR] ?? '', dirs.data, { recursive: true });
  await writeFile(join(dirs.data, '.koda-dev'), '');

  // Run steps take these in order. Every other call of a model gets the answer of the server.
  const replies: FakeReply[] = [];
  const provider = await startFakeProviderServer([
    ({ method, path, body }) =>
      method === 'POST' && path.endsWith('/chat/completions') && body.includes('"tools"')
        ? replies.shift()
        : undefined,
    ...defaultRoutes,
  ]);
  const child = spawn(
    process.execPath,
    [
      ...[CORE_CLI, 'serve', '--data-dir', dirs.data, '--listen', '127.0.0.1:0'],
      ...['--dev-attach', '--dev-origin', origin],
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env['PATH'] ?? '',
        ...{ HOME: dirs.home, USERPROFILE: dirs.home },
        ...{ TMPDIR: dirs.temp, TEMP: dirs.temp, TMP: dirs.temp },
        KODA_TEST_PROVIDER_BASE: provider.url,
        ...{ KODA_TEST_HOOKS: '1', KODA_TEST_CODE_PICKER: '1' },
        ...(faults ? { KODA_FAULTS: faults } : {}),
      },
    },
  );
  let said = '';
  for (const pipe of [child.stdout, child.stderr])
    pipe.on('data', (part: Buffer) => (said = (said + part.toString()).slice(-4_000)));
  const ended = new Promise<void>((done) => child.once('close', () => done()));
  const close = async () => {
    child.kill('SIGTERM');
    await ended;
    await provider.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  };

  let found = { port: 0, token: '' };
  const attachable = async (before: string) => {
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null) throw new Error(`the Core ended: ${said}`);
          const lock = await readFile(join(dirs.data, 'koda.lock.json'), 'utf8').catch(() => '');
          const token = await readFile(join(dirs.data, 'dev-attach.token'), 'utf8').catch(() => '');
          const port = Number(/"port":\s*(\d+)/.exec(lock)?.[1] ?? 0);
          if (port > 0 && token.length === 64 && token !== before) found = { port, token };
          return found.token !== before;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  };
  try {
    await attachable('');
    const { client, end } = await attach(origin, found.port, found.token);
    const seed: FlowSeed = await seedFlows(client, { home: dirs.home, provider: provider.url });
    // The page is the next client, and a used token is worth nothing.
    await end();
    await attachable(found.token);
    return {
      ...{ dirs, seed, replies, close, port: found.port },
      /** What the Core has written, whatever the page shows. */
      rows<T>(sql: string, ...args: unknown[]): T[] {
        const db = new Database(join(dirs.data, 'koda.db'), { readonly: true });
        try {
          return db.prepare(sql).all(...args) as T[];
        } finally {
          db.close();
        }
      },
      output: () => said,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
export type FlowCore = Awaited<ReturnType<typeof startCore>>;
