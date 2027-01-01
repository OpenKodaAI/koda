import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeClock, KodaError } from '../../kernel';
import { createTransport } from '../transport';
import { checkTarget, type Listener } from './address';
import { CONSUMERS } from './consumers';
import { createGuardedFetch, type GuardedFetchOptions } from './guarded-fetch';

/**
 * The `web-fetch` loopback exception (L03 §5.11, AC 17; L08 AC 26): a coding agent may fetch its
 * own dev server on a port its session's shell job holds, on the local target, never a Koda port;
 * every other loopback target stays refused.
 */

let server: Server;
let port: number;
const requests: string[] = [];

beforeEach(async () => {
  requests.length = 0;
  server = createServer((req, res) => {
    requests.push(req.url ?? '/');
    res.setHeader('content-type', 'text/html');
    res.end('<h1>dev server</h1>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

type Held = number | Listener;

/** Listeners as `/proc/net/tcp` shows them; a bare port is a `127.0.0.1` listener. */
const asListener = (h: Held): Listener =>
  typeof h === 'number' ? { inode: '1', address: '127.0.0.1', port: h } : h;

function guard(
  options: { held?: Record<string, Held[]>; others?: Listener[]; koda?: number[] } = {},
) {
  const transport = createTransport({ httpsProxy: 'http://127.0.0.1:9' });
  const held = options.held ?? {};
  return createGuardedFetch({
    clock: new FakeClock(),
    resolver: () => Promise.reject(new Error('no DNS for loopback')),
    transport,
    sessionPorts: {
      forSession: (sessionId) => Promise.resolve((held[sessionId] ?? []).map(asListener)),
      all: () =>
        Promise.resolve([...Object.values(held).flat().map(asListener), ...(options.others ?? [])]),
    },
    kodaPorts: { list: () => Promise.resolve(options.koda ?? []) },
    mediaAllowlist: { source: () => null },
  });
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof KodaError) return error.code;
    throw error;
  }
  return 'ok';
}

const own: GuardedFetchOptions = { sessionId: 'ses_A', local: true };

describe('L03 AC 17 / L08 AC 26: web_fetch reaches a loopback port its own session holds', () => {
  it('succeeds for the port held by a shell job of the same session, without the proxy', async () => {
    const g = guard({ held: { ses_A: [port] } });
    for (const host of ['127.0.0.1', 'localhost']) {
      const response = await g.fetch('web-fetch', `http://${host}:${port}/app`, own);
      expect(response.status).toBe(200);
      expect(response.loopback).toBe(true);
    }
    expect(requests).toEqual(['/app', '/app']);
  });

  it('fails net.ssrf_blocked for a port held by another session', async () => {
    const g = guard({ held: { ses_B: [port] } });
    expect(await code(g.fetch('web-fetch', `http://127.0.0.1:${port}/`, own))).toBe(
      'net.ssrf_blocked',
    );
  });

  it("fails net.ssrf_blocked for a port Koda's own server listens on", async () => {
    const g = guard({ held: { ses_A: [port] }, koda: [port] });
    expect(await code(g.fetch('web-fetch', `http://127.0.0.1:${port}/`, own))).toBe(
      'net.ssrf_blocked',
    );
  });

  it('fails net.ssrf_blocked for a port no Koda-started process holds', async () => {
    const g = guard({ held: { ses_A: [port + 1] } });
    expect(await code(g.fetch('web-fetch', `http://127.0.0.1:${port}/`, own))).toBe(
      'net.ssrf_blocked',
    );
  });

  it('applies only to web-fetch, on the local target, with a session', async () => {
    const g = guard({ held: { ses_A: [port] } });
    const url = `http://127.0.0.1:${port}/`;
    expect(await code(g.fetch('link-preview', url, own))).toBe('net.ssrf_blocked');
    expect(await code(g.fetch('web-fetch', url, { ...own, local: false }))).toBe(
      'net.ssrf_blocked',
    );
    expect(await code(g.fetch('web-fetch', url))).toBe('net.ssrf_blocked');
    expect(requests).toEqual([]);
  });

  it('re-checks a redirect from the dev server to another loopback port', async () => {
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${port + 1}/` });
      res.end();
    });
    const g = guard({ held: { ses_A: [port] } });
    expect(await code(g.fetch('web-fetch', `http://127.0.0.1:${port}/`, own))).toBe(
      'net.ssrf_blocked',
    );
  });

  it('adv-m3 tools #4: a session listener on [::1] does not open 127.0.0.1 on the same port', async () => {
    const g = guard({ held: { ses_A: [{ inode: '1', address: '::1', port }] } });
    expect(await code(g.fetch('web-fetch', `http://127.0.0.1:${port}/`, own))).toBe(
      'net.ssrf_blocked',
    );
    expect(requests).toEqual([]);
  });

  it('adv-m3 tools #4: a session listener on a LAN address opens no loopback address', async () => {
    const g = guard({ held: { ses_A: [{ inode: '1', address: '192.168.1.20', port }] } });
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      expect(await code(g.fetch('web-fetch', `http://${host}:${port}/`, own))).toBe(
        'net.ssrf_blocked',
      );
    }
    expect(requests).toEqual([]);
  });

  it('adv-m3 tools #4: a port another process also listens on is refused', async () => {
    const g = guard({
      held: { ses_A: [{ inode: '1', address: '::', port }] },
      others: [{ inode: '2', address: '127.0.0.1', port }],
    });
    expect(await code(g.fetch('web-fetch', `http://127.0.0.1:${port}/`, own))).toBe(
      'net.ssrf_blocked',
    );
  });

  it('adv-m3 tools #4: a dual-stack (::) listener of the session is reached on 127.0.0.1', async () => {
    const g = guard({ held: { ses_A: [{ inode: '1', address: '0:0:0:0:0:0:0:0', port }] } });
    const response = await g.fetch('web-fetch', `http://localhost:${port}/x`, own);
    expect(response.loopback).toBe(true);
    expect(requests).toEqual(['/x']);
  });

  it('L03 AC 17 / L08 AC 26: duplicate descriptors cannot mask a foreign or replaced listener', async () => {
    const socket = { inode: '1', address: '127.0.0.1', port };
    const replacement = { ...socket, inode: '2' };
    const ctx = {
      consumer: 'web-fetch' as const,
      policy: CONSUMERS['web-fetch'],
      sessionId: own.sessionId,
      local: true,
    };
    const target = new URL(`http://127.0.0.1:${port}/`);
    for (const listeners of [[socket, replacement], [replacement], []]) {
      await expect(
        checkTarget(target, ctx, {
          resolver: () => Promise.reject(new Error('no DNS')),
          sessionPorts: {
            forSession: () => Promise.resolve([socket, socket]),
            all: () => Promise.resolve(listeners),
          },
          kodaPorts: { list: () => [] },
        }),
      ).rejects.toMatchObject({ code: 'net.ssrf_blocked' });
    }
  });

  it('adv-m3 tools #4: never on a hop reached by a redirect from a non-loopback hop', async () => {
    const deps = {
      resolver: () => Promise.reject(new Error('no DNS')),
      sessionPorts: {
        forSession: () => Promise.resolve([{ inode: '1', address: '127.0.0.1', port }]),
        all: () => Promise.resolve([{ inode: '1', address: '127.0.0.1', port }]),
      },
      kodaPorts: { list: () => [] },
    };
    const ctx = {
      consumer: 'web-fetch' as const,
      policy: CONSUMERS['web-fetch'],
      sessionId: 'ses_A',
      local: true,
    };
    const url = new URL(`http://127.0.0.1:${port}/`);
    await expect(checkTarget(url, ctx, deps)).resolves.toMatchObject({ loopback: true });
    await expect(checkTarget(url, { ...ctx, afterRemoteHop: true }, deps)).rejects.toMatchObject({
      code: 'net.ssrf_blocked',
    });
  });

  it('adv-m3 tools #4: a Koda port listed asynchronously (dev attach) is refused', async () => {
    const g = guard({ held: { ses_A: [port] }, koda: [7317, port] });
    expect(await code(g.fetch('web-fetch', `http://127.0.0.1:${port}/`, own))).toBe(
      'net.ssrf_blocked',
    );
  });
});
