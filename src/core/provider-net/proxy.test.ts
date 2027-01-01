import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TEST_TLS,
  settleSockets,
  startConnectProxy,
  startTlsUpstream,
  type ConnectProxy,
  type TlsUpstream,
} from '../../../test/fake-provider-http';
import { KodaError } from '../kernel';
import { CANARY_KEY, CANARY_REF, policy, testFunnel, until } from './testing';

/**
 * The corporate-proxy path (L03 §5.11 "Proxy", R100; L04 §7) against a working `CONNECT` proxy
 * and a TLS vendor stand-in on loopback: the request (key included) reaches the vendor only inside
 * the tunnel, encrypted, and the certificate is checked against the vendor's host name.
 */

let upstream: TlsUpstream;
let proxy: ConnectProxy;
const crashes: unknown[] = [];
const onCrash = (error: unknown) => crashes.push(error);

beforeEach(async () => {
  upstream = await startTlsUpstream();
  proxy = await startConnectProxy();
  crashes.length = 0;
  process.on('uncaughtException', onCrash);
});
afterEach(async () => {
  process.off('uncaughtException', onCrash);
  await proxy.close();
  await upstream.close();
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

function funnelVia(host: string, trustFixture = true) {
  return testFunnel({
    userHosts: [host],
    resolver: () => Promise.resolve(['127.0.0.1']),
    proxy: { httpsProxy: proxy.url },
    ...(trustFixture ? { ca: TEST_TLS.cert } : {}),
  });
}

describe('HTTP funnel through a CONNECT proxy (finding: cleartext bypass)', () => {
  it('sends the keyed request only inside the TLS tunnel, never in clear', async () => {
    const t = funnelVia(TEST_TLS.host);
    const url = `https://${TEST_TLS.host}:${upstream.port}`;
    const { response } = await t.funnel.send(
      { url: `${url}/v1/chat`, method: 'POST', body: '{"prompt":"hello"}' },
      policy({ auth: { ref: CANARY_REF, style: 'bearer', origin: url } }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [] });
    await settleSockets();

    // The tunnel went to the checked IP literal, and the vendor saw the request decrypted.
    expect(proxy.connects).toEqual([`127.0.0.1:${upstream.port}`]);
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.requests[0]?.headers['authorization']).toBe(`Bearer ${CANARY_KEY}`);
    expect(upstream.requests[0]?.headers['host']).toBe(`${TEST_TLS.host}:${upstream.port}`);
    // Every connection the vendor accepted came from the proxy; none was cleartext.
    expect(upstream.cleartext).toEqual([]);
    expect(upstream.peers).toEqual(proxy.upstreamPorts);
    // Canary: the key and the body never crossed any socket in clear.
    const wire = Buffer.concat(proxy.fromClient);
    expect(wire.length).toBeGreaterThan(0);
    expect(wire.includes(Buffer.from(CANARY_KEY))).toBe(false);
    expect(wire.includes(Buffer.from('hello'))).toBe(false);
    expect(crashes).toEqual([]);
  });

  it('checks the certificate against the vendor host name, not the proxy or the IP', async () => {
    // `other.vendor.test` resolves to the same upstream, whose certificate names api.vendor.test.
    const t = funnelVia('other.vendor.test');
    const error = await failure(
      t.funnel.send(
        { url: `https://other.vendor.test:${upstream.port}/v1/models` },
        policy({
          auth: {
            ref: CANARY_REF,
            style: 'bearer',
            origin: `https://other.vendor.test:${upstream.port}`,
          },
        }),
      ),
    );
    expect(error.code).toBe('provider.unreachable');
    // An untrusted certificate fails the same way.
    const untrusted = funnelVia(TEST_TLS.host, false);
    expect(
      (
        await failure(
          untrusted.funnel.send(
            { url: `https://${TEST_TLS.host}:${upstream.port}/v1/models` },
            policy(),
          ),
        )
      ).code,
    ).toBe('provider.unreachable');
    await settleSockets();
    expect(upstream.requests).toEqual([]);
    expect(upstream.cleartext).toEqual([]);
    expect(Buffer.concat(proxy.fromClient).includes(Buffer.from(CANARY_KEY))).toBe(false);
    expect(crashes).toEqual([]);
  });

  it('a tunnel the proxy drops fails the call and cannot crash the process', async () => {
    proxy.mode = 'reset';
    const t = funnelVia(TEST_TLS.host);
    const error = await failure(
      t.funnel.send({ url: `https://${TEST_TLS.host}:${upstream.port}/v1/models` }, policy()),
    );
    expect(error.code).toBe('provider.unreachable');
    await settleSockets();
    expect(upstream.peers).toEqual([]);
    expect(crashes).toEqual([]);
  });
});

describe('timers and aborts cover DNS and the tunnel set-up (L04 §5.10)', () => {
  it('a first-byte timeout while the proxy holds the CONNECT cancels the request for good', async () => {
    proxy.mode = 'hold';
    const t = funnelVia(TEST_TLS.host);
    const url = `https://${TEST_TLS.host}:${upstream.port}`;
    const pending = failure(
      t.funnel.send(
        { url: `${url}/v1/chat`, method: 'POST', body: '{"prompt":"billed"}' },
        policy({ firstByteMs: 5_000, auth: { ref: CANARY_REF, style: 'bearer', origin: url } }),
      ),
    );
    await until(() => proxy.connects.length === 1);
    t.clock.advance(5_000);
    expect((await pending).code).toBe('provider.timeout');
    proxy.mode = 'tunnel';
    proxy.release();
    await settleSockets(200);
    expect(upstream.requests).toEqual([]);
    expect(crashes).toEqual([]);
  });

  it('an abort while the proxy holds the CONNECT sends nothing', async () => {
    proxy.mode = 'hold';
    const t = funnelVia(TEST_TLS.host);
    const controller = new AbortController();
    const pending = t.funnel.send(
      { url: `https://${TEST_TLS.host}:${upstream.port}/v1/chat`, signal: controller.signal },
      policy(),
    );
    await until(() => proxy.connects.length === 1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    proxy.release();
    await settleSockets(200);
    expect(upstream.requests).toEqual([]);
  });

  it('a DNS lookup that never answers times out; a late answer sends nothing', async () => {
    let answer: ((addresses: string[]) => void) | undefined;
    const t = testFunnel({
      userHosts: [TEST_TLS.host],
      resolver: () => new Promise((resolve) => (answer = resolve)),
      ca: TEST_TLS.cert,
    });
    const pending = failure(
      t.funnel.send(
        { url: `https://${TEST_TLS.host}:${upstream.port}/v1/models` },
        policy({ firstByteMs: 5_000 }),
      ),
    );
    await until(() => answer !== undefined);
    t.clock.advance(5_000);
    expect((await pending).code).toBe('provider.timeout');
    answer?.(['127.0.0.1']);
    await settleSockets();
    expect(upstream.peers).toEqual([]);
  });
});

describe('HTTP funnel: a proxy Koda cannot use (finding: silent direct fallback)', () => {
  it.each([
    ['an https:// proxy', 'https://127.0.0.1:3128'],
    ['a proxy URL that does not parse', 'not a url'],
  ])('fails with %s instead of going direct', async (_label, httpsProxy) => {
    const t = testFunnel({
      userHosts: [TEST_TLS.host],
      resolver: () => Promise.resolve(['127.0.0.1']),
      proxy: { httpsProxy },
      ca: TEST_TLS.cert,
    });
    const url = `https://${TEST_TLS.host}:${upstream.port}`;
    const error = await failure(
      t.funnel.send(
        { url: `${url}/v1/chat`, method: 'POST', body: '{}' },
        policy({ auth: { ref: CANARY_REF, style: 'bearer', origin: url } }),
      ),
    );
    expect(error.code).toBe('provider.unreachable');
    expect(error.detail).toBe('unsupported proxy');
    await settleSockets();
    expect(upstream.requests).toEqual([]);
    expect(upstream.peers).toEqual([]);
  });
});
