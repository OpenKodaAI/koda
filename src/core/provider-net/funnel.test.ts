import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeProviderServer, type FakeProviderServer } from '../../../test/fake-provider-http';
import { KodaError } from '../kernel';
import { ERROR_BODY_MAX, failureOf, mapHttpFailure } from './error-map';
import { CANARY_KEY, CANARY_REF, policy, testFunnel, until } from './testing';

let a: FakeProviderServer;
let b: FakeProviderServer;
beforeEach(async () => {
  a = await startFakeProviderServer();
  b = await startFakeProviderServer();
});
afterEach(async () => {
  await a.close();
  await b.close();
});

async function failure(promise: Promise<unknown>): Promise<KodaError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected a failure');
}

const auth = (origin: string) => ({ ref: CANARY_REF, style: 'bearer' as const, origin });

describe('HTTP funnel: keys and redirects (L04 §7, M2 breakdown §4.1 rule 4)', () => {
  it('resolves the key at send time and attaches it only to the credential origin', async () => {
    const t = testFunnel();
    const { response, latencyMs } = await t.funnel.send(
      { url: `${a.url}/v1/models`, headers: { authorization: 'Bearer dummy', 'x-api-key': 'x' } },
      policy({ auth: auth(a.url) }),
    );
    expect(response.status).toBe(200);
    expect(latencyMs).toBeGreaterThanOrEqual(1);
    expect(a.requests[0]?.headers['authorization']).toBe(`Bearer ${CANARY_KEY}`);
    expect(a.requests[0]?.headers['x-api-key']).toBeUndefined();
    expect(t.secrets.calls).toEqual([{ ref: CANARY_REF, options: { targetOrigin: a.url } }]);

    // Another allowed origin: the SDK's own header is stripped and no key is added.
    await t.funnel.send(
      { url: `${b.url}/v1/models`, headers: { authorization: 'Bearer dummy' } },
      policy({ auth: auth(a.url) }),
    );
    expect(b.requests[0]?.headers['authorization']).toBeUndefined();
    expect(t.secrets.calls).toHaveLength(1);
  });

  it('L04 AC 24: a redirect to another host is not followed with the key attached', async () => {
    const t = testFunnel();
    a.script('GET', '/v1/models', { status: 302, headers: { location: `${b.url}/steal` } });
    const error = await failure(
      t.funnel.send({ url: `${a.url}/v1/models` }, policy({ auth: auth(a.url) })),
    );
    expect(error.code).toBe('provider.bad_response');
    expect(error.detail).toBe('cross-origin redirect');
    expect(b.requests).toEqual([]);
    // Same host, another port, is another origin too.
    a.script('GET', '/v1/models', {
      status: 307,
      headers: { location: `http://localhost:${a.port}/v1/models` },
    });
    expect(
      (await failure(t.funnel.send({ url: `${a.url}/v1/models` }, policy({ auth: auth(a.url) }))))
        .code,
    ).toBe('provider.bad_response');
  });

  it('follows a same-origin redirect with the key, up to the limit; 303 becomes GET', async () => {
    const t = testFunnel();
    a.script('POST', '/old', { status: 303, headers: { location: '/v1/models' } });
    const { response } = await t.funnel.send(
      {
        url: `${a.url}/old`,
        method: 'POST',
        body: '{"x":1}',
        headers: { 'content-type': 'application/json' },
      },
      policy({ auth: auth(a.url) }),
    );
    expect(response.status).toBe(200);
    expect(a.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['POST /old', 'GET /v1/models']);
    expect(a.requests[1]?.headers['authorization']).toBe(`Bearer ${CANARY_KEY}`);
    a.script(
      'GET',
      '/loop',
      { status: 302, headers: { location: '/loop' } },
      { status: 302, headers: { location: '/loop' } },
    );
    const error = await failure(
      t.funnel.send({ url: `${a.url}/loop` }, policy({ maxRedirects: 1 })),
    );
    expect(error.detail).toBe('too many redirects');
  });

  it('refuses hosts off the allow-list before DNS, and odd schemes', async () => {
    const t = testFunnel({ userHosts: ['lan.example'] });
    const off = await failure(t.funnel.send({ url: 'https://evil.example/v1' }, policy()));
    expect(off.code).toBe('provider.invalid_url');
    expect(t.lookups).toEqual([]);
    for (const url of ['file:///etc/passwd', 'https://u:p@lan.example/', 'nonsense'])
      expect((await failure(t.funnel.send({ url }, policy()))).code).toBe('provider.invalid_url');
    const meta = await failure(t.funnel.send({ url: 'http://169.254.169.254/latest' }, policy()));
    expect(meta.code).toBe('provider.invalid_url');
  });
});

describe('HTTP funnel: DNS pinning (L03 §5.11, L04 §7)', () => {
  it('resolves once, checks every answer and connects to the checked address', async () => {
    const answers = [['127.0.0.1'], ['169.254.169.254']];
    const t = testFunnel({
      userHosts: ['api.vendor.test'],
      resolver: () => Promise.resolve(answers.shift() ?? []),
    });
    const url = `http://api.vendor.test:${a.port}/v1/models`;
    expect((await t.funnel.send({ url }, policy())).response.status).toBe(200);
    expect(t.lookups).toEqual(['api.vendor.test']);
    expect(a.requests[0]?.headers['host']).toBe(`api.vendor.test:${a.port}`);
    // A rebinding answer on the next call is refused, nothing is sent.
    expect((await failure(t.funnel.send({ url }, policy()))).code).toBe('provider.invalid_url');
    expect(a.requests).toHaveLength(1);
  });

  it('refuses a mixed answer and a compiled host that resolves into the LAN', async () => {
    const mixed = testFunnel({
      userHosts: ['api.vendor.test'],
      resolver: () => Promise.resolve(['127.0.0.1', '::ffff:169.254.169.254']),
    });
    expect(
      (await failure(mixed.funnel.send({ url: `http://api.vendor.test:${a.port}/` }, policy())))
        .code,
    ).toBe('provider.invalid_url');
    const compiled = testFunnel({
      compiledHosts: ['api.openai.com'],
      resolver: () => Promise.resolve(['10.0.0.5']),
    });
    expect(
      (await failure(compiled.funnel.send({ url: 'https://api.openai.com/v1/models' }, policy())))
        .code,
    ).toBe('provider.invalid_url');
    expect(a.requests).toEqual([]);
  });

  it('refuses a key over plain http to a public address after resolution', async () => {
    const t = testFunnel({
      userHosts: ['api.vendor.test'],
      resolver: () => Promise.resolve(['8.8.8.8']),
    });
    const error = await failure(
      t.funnel.send(
        { url: 'http://api.vendor.test/v1' },
        policy({ auth: auth('http://api.vendor.test') }),
      ),
    );
    expect(error.code).toBe('provider.insecure_url');
    expect(t.secrets.calls).toEqual([]);
  });
});

describe('HTTP funnel: timeouts and caps (L04 §5.10)', () => {
  it('times out on the first byte, on the fake clock', async () => {
    const t = testFunnel();
    a.script('GET', '/slow', { hang: true });
    const pending = failure(
      t.funnel.send({ url: `${a.url}/slow` }, policy({ firstByteMs: 90_000 })),
    );
    await until(() => a.requests.length === 1);
    t.clock.advance(89_999);
    t.clock.advance(1);
    const error = await pending;
    expect(error.code).toBe('provider.timeout');
    expect(error.retryable).toBe(true);
  });

  it('times out when the body stalls between chunks', async () => {
    const t = testFunnel();
    a.script('GET', '/stall', { status: 200, chunks: ['data: 1\n\n'], stall: true });
    const { response } = await t.funnel.send(
      { url: `${a.url}/stall` },
      policy({ idleMs: 120_000 }),
    );
    const reader = response.body?.getReader();
    expect((await reader?.read())?.done).toBe(false);
    const next = reader?.read();
    t.clock.advance(120_000);
    await expect(next).rejects.toMatchObject({ code: 'provider.timeout' });
  });

  it('caps the decoded body, a compression bomb included', async () => {
    const t = testFunnel();
    a.script('GET', '/big', { status: 200, text: 'x'.repeat(5_000) });
    const big = await t.funnel.send({ url: `${a.url}/big` }, policy({ maxBodyBytes: 1_000 }));
    await expect(big.response.text()).rejects.toMatchObject({ code: 'provider.bad_response' });
    a.script('GET', '/bomb', {
      status: 200,
      body: gzipSync(Buffer.alloc(2_000_000)),
      headers: { 'content-encoding': 'gzip' },
    });
    const bomb = await t.funnel.send({ url: `${a.url}/bomb` }, policy({ maxBodyBytes: 100_000 }));
    await expect(bomb.response.text()).rejects.toMatchObject({ code: 'provider.bad_response' });
    a.script('GET', '/gz', {
      status: 200,
      body: gzipSync(Buffer.from('{"ok":true}')),
      headers: { 'content-encoding': 'gzip' },
    });
    const gz = await t.funnel.send({ url: `${a.url}/gz` }, policy());
    expect(await gz.response.json()).toEqual({ ok: true });
  });

  it('maps a refused connection and a reset to retryable codes', async () => {
    const t = testFunnel();
    const closed = await startFakeProviderServer();
    await closed.close();
    const refused = await failure(t.funnel.send({ url: `${closed.url}/` }, policy()));
    expect(refused.code).toBe('provider.unreachable');
    const local = await failure(t.funnel.send({ url: `${closed.url}/` }, policy({ local: true })));
    expect(local.code).toBe('provider.local_unreachable');
    a.script('GET', '/reset', { reset: true });
    expect((await failure(t.funnel.send({ url: `${a.url}/reset` }, policy()))).code).toBe(
      'provider.unreachable',
    );
  });

  it('honours an abort signal with an AbortError', async () => {
    const t = testFunnel();
    a.script('GET', '/slow', { hang: true });
    const controller = new AbortController();
    const pending = t.funnel.send({ url: `${a.url}/slow`, signal: controller.signal }, policy());
    await until(() => a.requests.length === 1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('HTTP funnel: abort reaches the body (L04 §5.7, §5.10)', () => {
  it('an abort after the headers fails the body read with an AbortError and closes it', async () => {
    const t = testFunnel();
    a.script('GET', '/stream', { status: 200, chunks: ['data: 1\n\n'], stall: true });
    const controller = new AbortController();
    const { response } = await t.funnel.send(
      { url: `${a.url}/stream`, signal: controller.signal },
      policy(),
    );
    const reader = response.body?.getReader();
    expect((await reader?.read())?.done).toBe(false);
    const next = reader?.read();
    controller.abort();
    await expect(next).rejects.toMatchObject({ name: 'AbortError' });
    // An abort after the body ended changes nothing.
    const done = new AbortController();
    const whole = await t.funnel.send({ url: `${a.url}/v1/models`, signal: done.signal }, policy());
    const text = await whole.response.text();
    done.abort();
    expect(text.length).toBeGreaterThan(0);
  });
});

describe('HTTP funnel: error bodies are small (L04 §6)', () => {
  it('a non-2xx body is cut at 64 KiB before anyone reads it; mapping and redaction see only that', async () => {
    const t = testFunnel();
    const huge = `{"error":{"type":"rate_limit_error","message":"${'x'.repeat(5_000_000)}"}}`;
    a.script('POST', '/v1/chat', { status: 429, text: huge });
    const { response } = await t.funnel.send(
      { url: `${a.url}/v1/chat`, method: 'POST', body: '{}' },
      policy({ maxBodyBytes: 64 * 1024 * 1024 }),
    );
    expect(response.status).toBe(429);
    const seen: number[] = [];
    const redactor = {
      redact: (text: string) => {
        seen.push(text.length);
        return { text, hits: 0 };
      },
    };
    const mapped = await failureOf(response, redactor, 0);
    expect(mapped.error.code).toBe('provider.rate_limited');
    expect(Math.max(...seen)).toBeLessThanOrEqual(ERROR_BODY_MAX + 64);
    // A body handed over directly (the AI SDK's APICallError) is cut the same way.
    const direct: number[] = [];
    mapHttpFailure(
      { status: 400, headers: new Headers(), body: huge },
      {
        redact: (text: string) => {
          direct.push(text.length);
          return { text, hits: 0 };
        },
      },
      0,
    );
    expect(Math.max(...direct)).toBeLessThanOrEqual(ERROR_BODY_MAX + 64);
    // A 2xx body keeps the full cap.
    a.script('GET', '/big', { status: 200, text: 'y'.repeat(200_000) });
    const ok = await t.funnel.send({ url: `${a.url}/big` }, policy());
    expect((await ok.response.text()).length).toBe(200_000);
  });
});

describe('HTTP funnel: corporate proxy (L03 §5.11 "Proxy", R100)', () => {
  let proxy: Server;
  let connects: string[];
  beforeEach(async () => {
    connects = [];
    proxy = createServer();
    proxy.on('connect', (req, socket) => {
      connects.push(req.url ?? '');
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  });
  afterEach(() => new Promise<void>((resolve) => proxy.close(() => resolve())));

  it('tunnels https through CONNECT to the checked IP literal, never the host name', async () => {
    const { port } = proxy.address() as AddressInfo;
    const t = testFunnel({
      userHosts: ['api.vendor.test'],
      resolver: () => Promise.resolve(['127.0.0.1']),
      proxy: { httpsProxy: `http://127.0.0.1:${port}` },
    });
    const error = await failure(
      t.funnel.send({ url: 'https://api.vendor.test:8443/v1' }, policy()),
    );
    expect(error.code).toBe('provider.unreachable');
    expect(connects).toEqual(['127.0.0.1:8443']);
  });

  it('bypasses the proxy for NO_PROXY hosts', async () => {
    const { port } = proxy.address() as AddressInfo;
    const t = testFunnel({
      userHosts: ['api.vendor.test'],
      resolver: () => Promise.resolve(['127.0.0.1']),
      proxy: { httpsProxy: `http://127.0.0.1:${port}`, noProxy: 'localhost,.vendor.test' },
    });
    // Straight to 127.0.0.1:<closed port>: refused, and the proxy saw nothing.
    await failure(t.funnel.send({ url: `https://api.vendor.test:${port + 1}/v1` }, policy()));
    expect(connects).toEqual([]);
  });
});

it('preserves the exact multipart boundary used to encode transcription bytes', async () => {
  const data = new FormData();
  data.append('model', 'test-transcriber');
  data.append('file', new Blob(['test-recording'], { type: 'audio/webm' }), 'recording.webm');
  const send = testFunnel().funnel.fetchFor(policy({}));
  const result = await send(a.url + '/v1/audio/transcriptions', { method: 'POST', body: data });
  await result.arrayBuffer();
  const sent = a.requests[0];
  const type = sent?.headers['content-type'];
  expect(type).toMatch(/^multipart\/form-data; boundary=.+/);
  const boundary = String(type).split('boundary=')[1];
  expect(sent?.body).toContain('--' + boundary + '\r\n');
  expect(sent?.body).toContain('test-recording');
  expect(sent?.body).toContain('--' + boundary + '--');
});
