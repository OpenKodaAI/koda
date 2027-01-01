import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LOCAL_DISCOVERY_TARGETS } from '@koda/contracts/providers/brands';
import { startFakeProviderServer, type FakeProviderServer } from '../../../test/fake-provider-http';
import type { PullProgress } from './ports';
import { KEYED, connection, testNet, until } from './testing';

let server: FakeProviderServer;
beforeEach(async () => {
  server = await startFakeProviderServer();
});
afterEach(async () => {
  await server.close();
});

describe('local discovery (L04 §5.7)', () => {
  it('L04 AC 17: probes loopback literals only and never localhost or a LAN host', () => {
    for (const target of LOCAL_DISCOVERY_TARGETS) {
      const host = new URL(target.baseUrl).hostname;
      expect(['127.0.0.1', '[::1]']).toContain(host);
    }
  });

  it('L04 AC 17: finds Ollama and LM Studio on loopback and reports their models', async () => {
    const { net } = testNet(server.url);
    const found = await net.discoverLocal();
    expect(found).toEqual([
      {
        server: 'ollama',
        brand: 'ollama',
        baseUrl: server.url,
        models: [{ slug: 'fake-model:latest', kind: 'chat' }],
      },
      {
        server: 'lmstudio',
        brand: 'custom',
        baseUrl: `${server.url}/v1`,
        models: [
          expect.objectContaining({ slug: 'fake-model' }),
          expect.objectContaining({ slug: 'fake-vlm' }),
        ],
      },
    ]);
    // Discovery never sends a key and never creates anything: only GETs.
    expect(server.requests.every((r) => r.method === 'GET')).toBe(true);
    expect(server.requests.some((r) => r.headers['authorization'] !== undefined)).toBe(false);
  });

  it('L04 AC 17: gives up on a silent server after 800 ms on the clock', async () => {
    const { net, clock } = testNet(server.url);
    server.script('GET', '/api/version', { hang: true });
    server.script('GET', '/api/v0/models', { hang: true });
    const pending = net.discoverLocal();
    await until(() => server.requests.length >= 2);
    clock.advance(799);
    expect(clock.pendingTimers()).toBeGreaterThan(0);
    clock.advance(1);
    expect(await pending).toEqual([]);
  });

  it('L04 AC 17: one 800 ms budget per target covers the version probe and the listing', async () => {
    const { net, clock } = testNet(server.url);
    let answer = () => {};
    const after = new Promise<void>((resolve) => (answer = resolve));
    server.script('GET', '/api/version', { status: 200, json: { version: '0.9.0' }, after });
    server.script('GET', '/api/tags', { hang: true });
    server.script('GET', '/api/v0/models', { hang: true });
    const pending = net.discoverLocal();
    await until(() => server.requests.length >= 2);
    clock.advance(700);
    answer();
    await until(() => server.requests.some((r) => r.path === '/api/tags'));
    // The listing gets what is left of the 800 ms, not 800 ms of its own.
    clock.advance(100);
    expect(await pending).toEqual([]);
  });

  it('LM Studio: the /v1/models fallback shares the 800 ms budget', async () => {
    const { net, clock } = testNet(server.url);
    let answer = () => {};
    const after = new Promise<void>((resolve) => (answer = resolve));
    server.script('GET', '/api/version', { status: 500, text: 'not ollama' });
    server.script('GET', '/api/v0/models', { status: 404, text: 'no', after });
    server.script('GET', '/models', { hang: true });
    const pending = net.discoverLocal();
    await until(() => server.requests.some((r) => r.path === '/api/v0/models'));
    clock.advance(700);
    answer();
    // The test base stands in for `http://127.0.0.1:1234/v1`, so the fallback asks `/models`.
    await until(() => server.requests.some((r) => r.path === '/models'));
    clock.advance(100);
    expect(await pending).toEqual([]);
  });

  it('L04 AC 17: nothing listens → empty result, nothing created', async () => {
    const closed = await startFakeProviderServer();
    await closed.close();
    const { net } = testNet(closed.url);
    expect(await net.discoverLocal()).toEqual([]);
  });

  it('skips a server that answers with an error', async () => {
    const { net } = testNet(server.url);
    server.script('GET', '/api/version', { status: 500, text: 'boom' });
    const found = await net.discoverLocal();
    expect(found.map((f) => f.server)).toEqual(['lmstudio']);
  });
});

describe('Ollama pull (L04 §5.7)', () => {
  it('L04 AC 18 (progress half): relays NDJSON progress and resolves on success', async () => {
    const { net } = testNet(server.url);
    const progress: PullProgress[] = [];
    await net.pull(connection('ollama'), 'fake-model', { onProgress: (p) => progress.push(p) });
    expect(progress.at(-1)).toEqual({ status: 'success', completedBytes: null, totalBytes: null });
    expect(progress.some((p) => p.totalBytes !== null)).toBe(true);
    const sent = server.requests.find((r) => r.path === '/api/pull');
    expect(JSON.parse(sent?.body ?? '{}')).toEqual({ model: 'fake-model', stream: true });
  });

  it('fails provider.pull_failed on an error line, redacted', async () => {
    const { net } = testNet(server.url);
    server.script('POST', '/api/pull', {
      status: 200,
      chunks: [
        '{"status":"pulling manifest"}\n',
        '{"error":"pull model manifest: file does not exist"}\n',
      ],
    });
    await expect(
      net.pull(connection('ollama'), 'nope', { onProgress: () => undefined }),
    ).rejects.toMatchObject({ code: 'provider.pull_failed' });
  });

  it('fails provider.pull_failed when the stream ends without success', async () => {
    const { net } = testNet(server.url);
    server.script('POST', '/api/pull', { status: 200, chunks: ['{"status":"downloading"}\n'] });
    await expect(
      net.pull(connection('ollama'), 'x', { onProgress: () => undefined }),
    ).rejects.toMatchObject({ code: 'provider.pull_failed' });
  });

  it('an abort mid-stream cancels the pull at once (rpc.cancelled)', async () => {
    const { net } = testNet(server.url);
    server.script('POST', '/api/pull', {
      status: 200,
      chunks: ['{"status":"downloading","total":100,"completed":1}\n'],
      stall: true,
    });
    const controller = new AbortController();
    const progress: PullProgress[] = [];
    const pending = net.pull(connection('ollama'), 'big', {
      onProgress: (p) => progress.push(p),
      signal: controller.signal,
    });
    await until(() => progress.length === 1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'rpc.cancelled' });
  });

  it('refuses a connection that is not local Ollama (provider.not_local)', async () => {
    const { net } = testNet(server.url);
    await expect(
      net.pull(connection('openai'), 'x', { onProgress: () => undefined }),
    ).rejects.toMatchObject({ code: 'provider.not_local' });
    expect(server.requests).toHaveLength(0);
  });
});

describe('OpenRouter key and the catalogue (L04 §5.3, §5.11)', () => {
  it('reads /api/v1/key with the key', async () => {
    const { net } = testNet(server.url);
    server.script('GET', '/api/v1/key', {
      status: 200,
      json: { data: { limit: 10, usage: 2.5, limit_reset: 'monthly' } },
    });
    expect(await net.openRouterKey(connection('openrouter'), KEYED)).toEqual({
      limitUsd: 10,
      usageUsd: 2.5,
      limitReset: 'monthly',
    });
  });

  it('fetches api.json with If-None-Match and returns not-modified on 304', async () => {
    const { net } = testNet(server.url);
    const first = await net.fetchCatalogue({});
    expect(first.status).toBe('ok');
    if (first.status !== 'ok') return;
    expect(JSON.parse(new TextDecoder().decode(first.body))).toBeTypeOf('object');
    expect(first.etag).not.toBeNull();
    server.script('GET', '/api.json', { status: 304 });
    expect(await net.fetchCatalogue({ etag: first.etag })).toEqual({ status: 'not-modified' });
    const second = server.requests.at(-1);
    expect(second?.headers['if-none-match']).toBe(first.etag);
    expect(second?.headers['user-agent']).toBe('Koda-Catalogue/1');
    expect(second?.headers['authorization']).toBeUndefined();
  });

  it('never follows a catalogue redirect, even same-origin', async () => {
    const { net } = testNet(server.url);
    server.script('GET', '/api.json', { status: 302, headers: { location: '/other.json' } });
    await expect(net.fetchCatalogue({})).rejects.toMatchObject({ code: 'provider.bad_response' });
  });

  it('caps the catalogue at 25 MB', async () => {
    const { net } = testNet(server.url);
    server.script('GET', '/api.json', { status: 200, body: new Uint8Array(25 * 1024 * 1024 + 1) });
    await expect(net.fetchCatalogue({})).rejects.toMatchObject({ code: 'provider.bad_response' });
  });
});
