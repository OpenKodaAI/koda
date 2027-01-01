import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startConnectProxy, type ConnectProxy } from '../../../../test/fake-provider-http';
import { createTransport } from '../transport';
import { withinPrefix } from './media-allowlist';

/**
 * adv-m3 tools #20: with a proxy configured, a guarded `http:` hop goes through it (a `CONNECT`
 * tunnel to the checked address), never direct; the media allow-list prefix matches on a segment
 * boundary.
 */

let server: Server;
let port: number;
let proxy: ConnectProxy;
beforeEach(async () => {
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/plain');
    res.end('plain http page');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  proxy = await startConnectProxy();
});
afterEach(async () => {
  await proxy.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function get(tunnelHttp: boolean): Promise<string> {
  const transport = createTransport({ httpsProxy: proxy.url }, { tunnelHttp });
  try {
    const res = await transport.send(
      {
        url: new URL(`http://public.example:${port}/`),
        method: 'GET',
        headers: {},
        body: undefined,
        pinned: { host: 'public.example', address: '127.0.0.1', trust: 'compiled' },
      },
      () => undefined,
    );
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    transport.close();
  }
}

describe('guarded http through a configured proxy (adv-m3 tools #20)', () => {
  it('tunnels an http hop through the proxy to the checked address', async () => {
    expect(await get(true)).toBe('plain http page');
    expect(proxy.connects).toEqual([`127.0.0.1:${port}`]);
  });

  it('the provider funnel keeps http direct (local and LAN servers)', async () => {
    expect(await get(false)).toBe('plain http page');
    expect(proxy.connects).toEqual([]);
  });

  it.each([
    ['/u', '/u', true],
    ['/u', '/u/x.png', true],
    ['/u', '/uploads-evil/x.png', false],
    ['/u/', '/u/x.png', true],
    ['/u/', '/uv', false],
  ])('prefix %s admits %s: %s', (prefix, path, ok) => {
    expect(withinPrefix(path, prefix)).toBe(ok);
  });
});
