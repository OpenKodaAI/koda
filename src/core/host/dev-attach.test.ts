import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/websocket';
import type { FeedFrame, KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { openTestCore } from '../api/testing';
import { createWsServer } from '../api';
import { DEFAULT_DEV_ORIGIN, dataDirLayout, loadHostArgs, type ServeOptions } from '../kernel';
import {
  DEV_ATTACH_REFUSED,
  DEV_MARKER_FILE,
  checkDevAttach,
  startDevAttach,
  tokenMatches,
  type DevAttachServer,
} from './dev-attach';

const serveOptions = (over: Partial<ServeOptions> = {}): ServeOptions => ({
  listen: { host: '127.0.0.1', port: 0 },
  devAttach: true,
  iKnow: false,
  devOrigin: DEFAULT_DEV_ORIGIN,
  ...over,
});

describe('dev attach refusal rules', () => {
  const dirs = { platform: 'linux' as const, home: '/home/ada', env: {} };

  it('L01 AC 20: --dev-attach --listen 0.0.0.0:7317 is refused (exit 2)', () => {
    const { serve } = loadHostArgs(
      ['serve', '--dev-attach', '--listen', '0.0.0.0:7317', '--data-dir', '/x/Koda Dev'],
      dirs,
    );
    expect(checkDevAttach(serve, '/x/Koda Dev', () => true)).toEqual({
      ok: false,
      reason: 'not-loopback',
    });
  });

  it('L01 AC 20: a data dir without the dev marker is refused unless --i-know', () => {
    const none = () => false;
    expect(checkDevAttach(serveOptions(), '/data/koda-core', none)).toEqual({
      ok: false,
      reason: 'not-dev-data-dir',
    });
    expect(checkDevAttach(serveOptions({ iKnow: true }), '/data/koda-core', none)).toEqual({
      ok: true,
      warning: 'i-know',
    });
    expect(checkDevAttach(serveOptions(), '/data/Koda Dev', none)).toEqual({ ok: true });
    const marker = (p: string) => p === join('/data/dev', DEV_MARKER_FILE);
    expect(checkDevAttach(serveOptions(), '/data/dev', marker)).toEqual({ ok: true });
    expect(
      checkDevAttach(serveOptions({ listen: { host: '::1', port: 1 } }), '/x', marker),
    ).toEqual({ ok: false, reason: 'not-dev-data-dir' });
  });

  it('compares tokens in constant time and rejects other lengths', () => {
    expect(tokenMatches('abc', 'abc')).toBe(true);
    expect(tokenMatches('abd', 'abc')).toBe(false);
    expect(tokenMatches('ab', 'abc')).toBe(false);
  });
});

describe('dev attach server', () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  async function start() {
    const opened = openTestCore();
    writeFileSync(join(opened.dataDir, DEV_MARKER_FILE), '');
    const layout = dataDirLayout(opened.dataDir);
    let n = 0;
    const ws = createWsServer(opened.core);
    const server: DevAttachServer = await startDevAttach({
      attach: (socket, context) => ws.attach(socket, context),
      layout,
      serve: serveOptions(),
      clock: opened.clock,
      logger: opened.logger,
      randomToken: () => `token-${++n}`.padEnd(64, '0'),
    });
    cleanup = async () => {
      await server.close();
      opened.close();
    };
    const url = `ws://127.0.0.1:${server.port}`;
    return { opened, layout, server, url };
  }

  const connect = (url: string, origin = DEFAULT_DEV_ORIGIN) =>
    new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(url, { origin });
      socket.once('open', () => resolve(socket));
      socket.once('error', reject);
    });
  const closed = (socket: WebSocket) =>
    new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));

  function clientOf(socket: WebSocket): KodaClient {
    return createORPCClient(new RPCLink({ websocket: socket as unknown as globalThis.WebSocket }));
  }

  it('writes a 0600 token file and marks the lock file; deletes the token at close', async () => {
    const { layout, server } = await start();
    const token = readFileSync(layout.devAttachToken, 'utf8');
    expect(token).toHaveLength(64);
    if (process.platform !== 'win32') {
      expect(statSync(layout.devAttachToken).mode & 0o777).toBe(0o600);
    }
    const info = JSON.parse(readFileSync(layout.lockInfo, 'utf8')) as Record<string, unknown>;
    expect(server.port).toBeGreaterThan(0);
    expect(info).toMatchObject({
      devAttach: true,
      listen: { host: '127.0.0.1', port: server.port },
    });
    expect(JSON.stringify(info)).not.toContain(token);
    await server.close();
    expect(existsSync(layout.devAttachToken)).toBe(false);
  });

  it('writes the token only once it listens: a busy port leaves no token file', async () => {
    const { server } = await start();
    const opened = openTestCore();
    const layout = dataDirLayout(opened.dataDir);
    try {
      await expect(
        startDevAttach({
          attach: () => undefined,
          layout,
          serve: serveOptions({ listen: { host: '127.0.0.1', port: server.port } }),
          clock: opened.clock,
          logger: opened.logger,
        }),
      ).rejects.toThrow();
      expect(existsSync(layout.devAttachToken)).toBe(false);
    } finally {
      opened.close();
    }
  });

  it('serves the contract as local-desktop after the token', async () => {
    const { layout, url } = await start();
    const socket = await connect(url);
    socket.send(readFileSync(layout.devAttachToken, 'utf8'));
    const hello = await clientOf(socket).system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1.0.0' },
    });
    expect(hello.principal).toBe('local-desktop');
    socket.close();
  });

  it('L01 §3.7: a stream that fails on its first frame keeps its code over the socket', async () => {
    const { layout, url } = await start();
    const socket = await connect(url);
    socket.send(readFileSync(layout.devAttachToken, 'utf8'));
    const client = clientOf(socket);
    const codeOf = async (open: () => Promise<AsyncIterator<unknown>>) => {
      try {
        await (await open()).next();
        return 'ok';
      } catch (error) {
        return (error as { code?: unknown; data?: { code?: unknown } }).code;
      }
    };
    const missing = 'job_01JF0000000000000000000099';
    expect(await codeOf(() => client.providers.pullProgress({ jobId: missing }))).toBe(
      'rpc.not_found',
    );
    expect(await codeOf(() => client.jobs.watch({ jobId: missing }))).toBe('rpc.not_found');
    socket.close();
  });

  it('L01 §3.5: stores client.connected and client.disconnected with kind dev-attach', async () => {
    const { opened, layout, url } = await start();
    const socket = await connect(url);
    socket.send(readFileSync(layout.devAttachToken, 'utf8'));
    await clientOf(socket).system.ping({});
    const done = closed(socket);
    socket.close();
    await done;
    const kinds = () =>
      opened.core.db.conn
        .prepare("select name, payload from events where name like 'client.%' order by seq")
        .all()
        .map((row) => {
          const { name, payload } = row as { name: string; payload: string };
          return `${name}:${(JSON.parse(payload) as { kind: string }).kind}`;
        });
    // The server sees the close a moment after the client does.
    for (let i = 0; i < 1_000 && kinds().length < 2; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(kinds()).toEqual(['client.connected:dev-attach', 'client.disconnected:dev-attach']);
  });

  it('L01 AC 22: a foreign Origin is refused even with the correct token', async () => {
    const { layout, url } = await start();
    const socket = await connect(url, 'http://evil.example');
    const code = closed(socket);
    socket.send(readFileSync(layout.devAttachToken, 'utf8'));
    expect(await code).toBe(DEV_ATTACH_REFUSED);
  });

  it('L01 AC 22: a second upgrade while one is open is refused even with the correct token', async () => {
    const { layout, url } = await start();
    const token = readFileSync(layout.devAttachToken, 'utf8');
    const first = await connect(url);
    first.send(token);
    const second = await connect(url);
    const code = closed(second);
    second.send(token);
    expect(await code).toBe(DEV_ATTACH_REFUSED);
    expect(first.readyState).toBe(WebSocket.OPEN);
    first.close();
  });

  it('refuses a wrong token, and rotates the token when the bound socket closes', async () => {
    const { layout, url } = await start();
    const wrong = await connect(url);
    const wrongCode = closed(wrong);
    wrong.send('nope');
    expect(await wrongCode).toBe(DEV_ATTACH_REFUSED);

    const token = readFileSync(layout.devAttachToken, 'utf8');
    const socket = await connect(url);
    socket.send(token);
    await clientOf(socket).system.ping({});
    const done = closed(socket);
    socket.close();
    await done;
    // The server sees the close a moment after the client does.
    for (let i = 0; i < 1_000 && readFileSync(layout.devAttachToken, 'utf8') === token; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const rotated = readFileSync(layout.devAttachToken, 'utf8');
    expect(rotated).not.toBe(token);

    const stale = await connect(url);
    const staleCode = closed(stale);
    stale.send(token);
    expect(await staleCode).toBe(DEV_ATTACH_REFUSED);
  });

  it('L01 AC 16 (websocket): a feed subscriber that stops acknowledging gets resync once its backlog passes 2 000 entries', async () => {
    const { opened, layout, url } = await start();
    const append = (entityId: string) =>
      opened.core.db.write((tx) =>
        opened.core.feed.append(tx, [{ topic: 'agents', entityId, op: 'upsert' }]),
      );
    for (let i = 0; i < 2_000; i++) append(`agt_${i}`);
    const socket = await connect(url);
    socket.send(readFileSync(layout.devAttachToken, 'utf8'));
    const stream = await clientOf(socket).feed.changes({ after: 0, streamId: 'ws-credit-1' });
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    };
    /** Frames until `until`, advancing the fake clock between waits (coalescing, heartbeats). */
    const frames = async (until: (got: FeedFrame[]) => boolean): Promise<FeedFrame[]> => {
      const got: FeedFrame[] = [];
      let pending = stream.next();
      for (let step = 0; step < 2_000 && !until(got); step++) {
        const result = await Promise.race([pending, settle().then(() => undefined)]);
        if (result === undefined) {
          opened.clock.advance(50);
          continue;
        }
        if (result.done) break;
        got.push(result.value);
        if (!until(got)) pending = stream.next();
      }
      return got;
    };
    const count = (got: FeedFrame[]) =>
      got.reduce((sum, f) => sum + (f.type === 'items' ? f.items.length : 0), 0);
    const sent = await frames((g) => count(g) >= 2_000);
    expect(count(sent)).toBe(2_000);
    expect(sent.every((f) => f.type === 'items' && f.items.length <= 500)).toBe(true);

    // The buffer is full: nothing more is sent, and one more change overflows it.
    const next = frames((g) => g.length >= 1);
    await settle();
    append('agt_more');
    expect(await next).toEqual([{ type: 'resync', head: 2_001 }]);
    await stream.return?.();
    socket.close();
  }, 60_000);
});
