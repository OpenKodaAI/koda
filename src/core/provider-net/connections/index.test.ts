import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startTlsUpstream, TEST_TLS } from '../../../../test/fake-provider-http';
import { FakeClock } from '../../kernel';
import { neverSent } from '../connection-transport';
import { createConnectionTransport } from './index';

const clock = new FakeClock();
const resolver = vi.fn(async (_host: string) => ['93.184.216.34']);
const net = createConnectionTransport({ clock, resolver });
const policy = { kind: 'mcp-oauth', allowedOrigins: [] } as const;
const blocked = { code: 'net.ssrf_blocked' };
afterEach(() => {
  resolver.mockClear();
});

describe('L03 AC 45 and L15 AC 36', () => {
  it.each([
    'https://169.254.169.254',
    'https://[::ffff:a9fe:a9fe]',
    'https://metadata.google.internal',
    'http://10.0.0.5:8080',
    'https://[fe80::1]',
    'https://100.100.100.200',
    'https://[::]',
  ])('never exempts %s', async (origin) => {
    await expect(
      net.checkOAuth(origin, { ...policy, allowedOrigins: [origin], serverOrigin: origin }),
    ).rejects.toMatchObject(blocked);
    expect(resolver).not.toHaveBeenCalled();
  });
  it.each(['https://10.0.0.5:8443', 'https://public.test:8443', 'https://10.0.0.5'])(
    'requires a fresh approval for %s',
    async (origin) => {
      await expect(net.checkOAuth(origin, policy)).rejects.toMatchObject({
        ...blocked,
        detail: 'private_origin',
      });
      await net.checkOAuth(origin, { ...policy, allowedOrigins: [origin] });
      await expect(net.checkOAuth(origin, policy)).rejects.toMatchObject(blocked);
    },
  );
  it('checks all DNS answers again after preflight', async () => {
    const origin = 'https://bound.test';
    await net.checkOAuth(origin, policy);
    resolver.mockResolvedValueOnce(['93.184.216.34', '169.254.169.254']);
    await expect(
      net.send(new Request(origin), { ...policy, allowedOrigins: [origin] }),
    ).rejects.toMatchObject(blocked);
    expect(resolver).toHaveBeenCalledTimes(2);
  });
  it('keeps HTTP exclusive to configured loopback and refuses redirects and cookies', async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(req.url ?? '');
      if (req.url === '/redirect') res.writeHead(302, { location: '/follow' });
      res.end(req.headers.cookie ?? req.headers.referer ?? 'ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error();
      const origin = 'http://127.0.0.1:' + address.port;
      await expect(
        net.checkOAuth(origin, { ...policy, allowedOrigins: [origin] }),
      ).rejects.toMatchObject(blocked);
      const approved = { ...policy, serverOrigin: origin };
      const response = await net.send(
        new Request(origin, { headers: { cookie: 'no', referer: 'no' } }),
        approved,
      );
      expect(await response.text()).toBe('ok');
      await expect(net.send(new Request(origin + '/redirect'), approved)).rejects.toMatchObject(
        blocked,
      );
      expect(seen).toEqual(['/', '/redirect']);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
  it('aborts stalled DNS on the connect deadline', async () => {
    resolver.mockImplementationOnce(() => new Promise(() => {}));
    const result = net.checkOAuth('https://stall.test', policy);
    clock.advance(5000);
    await expect(result).rejects.toMatchObject({ code: 'net.timeout' });
  });
});
it('L20 AC 14: only return manual forge redirects for an opted-in GET, without following', async () => {
  const server = await startTlsUpstream((req, res) => {
    const url = req.url ?? '';
    const headers = ['Set-Cookie', 'opaque=fixture'];
    if (url !== '/missing') headers.push('Location', '/download');
    if (url === '/duplicate') headers.push('Location', '/other');
    res.writeHead(url === '/unexpected' ? 305 : 302, headers).end();
  });
  const client = createConnectionTransport({
    clock,
    testCa: TEST_TLS.cert,
    resolver: async () => ['127.0.0.1'],
  });
  const origin = 'https://' + TEST_TLS.host + ':' + server.port;
  const base = { kind: 'integration', origins: [origin], configuredOrigin: origin } as const;
  const forge = { ...base, manualForgeRedirect: true } as const;
  const request = (path: string, method = 'GET') =>
    new Request(origin + path, { redirect: 'manual', method });
  try {
    await expect(client.send(request('/no-opt-in'), base)).rejects.toMatchObject(blocked);
    await expect(client.send(new Request(origin + '/auto'), forge)).rejects.toMatchObject(blocked);
    for (const method of ['POST', 'PUT', 'HEAD'])
      await expect(client.send(request('/method', method), forge)).rejects.toMatchObject(blocked);
    for (const path of ['/missing', '/duplicate', '/unexpected'])
      await expect(client.send(request(path), forge)).rejects.toMatchObject(blocked);
    const response = await client.send(request('/job'), forge);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/download');
    expect(response.headers.get('set-cookie')).toBeNull();
    await response.body?.cancel();
    expect(server.requests.map((r) => r.path)).toEqual([
      '/no-opt-in',
      '/auto',
      '/method',
      '/method',
      '/method',
      '/missing',
      '/duplicate',
      '/unexpected',
      '/job',
    ]);
  } finally {
    client.close();
    await server.close();
  }
});
it('L15 AC 11 enforces each consumer destination and method before DNS', async () => {
  const req = new Request('https://other.test', {
    method: 'POST',
    headers: { authorization: 'Bearer fixture' },
  });
  for (const p of [
    { kind: 'mcp', origin: 'https://ok.test' },
    { kind: 'integration', origins: ['https://ok.test'] },
    { kind: 'runtime', origins: ['https://other.test'], maxBytes: 20 },
    { kind: 'registry' },
  ] as const)
    await expect(net.send(req, p)).rejects.toMatchObject(blocked);
  expect(resolver).not.toHaveBeenCalled();
});
it('L03 AC 45 does not resolve a destination after close or caller cancellation', async () => {
  const client = createConnectionTransport({ clock, resolver });
  const signal = AbortSignal.abort();
  await expect(client.checkOAuth('https://unused.test', policy, signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  client.close();
  await expect(client.send(new Request('https://unused.test'), policy)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(resolver).not.toHaveBeenCalled();
});
it('L03 AC 45 a streaming challenge can be cancelled without waiting for an SSE stream to finish', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': alive\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error();
    const serverOrigin = 'http://127.0.0.1:' + address.port;
    let done = false;
    const pending = net
      .send(
        new Request(serverOrigin, { headers: { accept: 'application/json, text/event-stream' } }),
        { ...policy, serverOrigin },
      )
      .then(async (r) => {
        await r.body?.cancel();
        done = true;
      });
    try {
      await vi.waitFor(() => expect(done).toBe(true));
    } finally {
      server.closeAllConnections();
      await pending.catch(() => undefined);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
it('L03 §5.11 / R4070: marks only the failures that happen before the request can leave', async () => {
  const received: string[] = [];
  const server = await startTlsUpstream((req, res) => {
    received.push(req.url ?? '');
    res.destroy();
  });
  const origin = 'https://' + TEST_TLS.host + ':' + server.port;
  const integration = { kind: 'integration', origins: [origin], configuredOrigin: origin } as const;
  const failure = async (ca: string | undefined, addresses: string[], path: string) => {
    const client = createConnectionTransport({
      clock,
      testCa: ca,
      resolver: async () => addresses,
    });
    try {
      const request = new Request(origin + path, { method: 'POST', body: '{}' });
      return await client.send(request, integration).catch((e: unknown) => e);
    } finally {
      client.close();
    }
  };
  const lost = await failure(TEST_TLS.cert, ['127.0.0.1'], '/lost');
  const untrusted = await failure(undefined, ['127.0.0.1'], '/untrusted');
  const unresolved = await failure(TEST_TLS.cert, [], '/unresolved');
  await server.close();
  const refused = await failure(TEST_TLS.cert, ['127.0.0.1'], '/refused');
  for (const error of [lost, untrusted, unresolved, refused])
    expect(error).toMatchObject({ code: 'net.unreachable' });
  expect([lost, untrusted, unresolved, refused].map(neverSent)).toEqual([false, true, true, true]);
  expect(received).toEqual(['/lost']);
});
