import { once } from 'node:events';
import { connect } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realClock } from '../kernel';
import { testKernel } from '../kernel/testing';
import { isDeniedAddress } from './dialer';
import { randomToken } from './index';
import type { EgressProxy } from './ports';
import { createEgressProxy } from './server';
import {
  basic,
  exchange,
  fakePolicy,
  fakeUpstream,
  keepingSite,
  loopbackDialer,
  recordingApprovals,
  recordingEvents,
  tokenOf,
} from './testing';

const RUN = 'run_01JM0CK0000000000000000001';
const AGENT = 'agt_01JM0CK0000000000000000001';

let upstream: Awaited<ReturnType<typeof fakeUpstream>>;
let proxy: EgressProxy;
let approvals: ReturnType<typeof recordingApprovals>;
let events: ReturnType<typeof recordingEvents>;
let dialer: ReturnType<typeof loopbackDialer>;

function build(
  policy = fakePolicy({ allowed: ['pypi.org'], writeCapable: ['github.com'] }),
  handshakeIdleMs = 10_000,
) {
  approvals = recordingApprovals();
  events = recordingEvents();
  dialer = loopbackDialer(upstream.port);
  proxy = createEgressProxy({
    policy,
    approvals,
    events,
    dialer,
    token: randomToken,
    logger: testKernel().logger,
    handshakeIdleMs,
  });
  return proxy;
}

const connectRequest = (host: string, token: string | null) =>
  `CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n` +
  (token === null ? '' : `Proxy-Authorization: ${basic(token)}\r\n`) +
  '\r\n';

const has = (text: string) => (received: Buffer) => received.toString('latin1').includes(text);

beforeEach(async () => {
  upstream = await fakeUpstream();
});
const useSite = async () => {
  await upstream.close();
  upstream = await keepingSite();
};
afterEach(async () => {
  await proxy.close();
  await upstream.close();
});

describe('egress proxy listeners (L09 §5.11)', () => {
  it('L08 AC 24: an allowed CONNECT tunnels and marks the group as connected', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    expect(listener.connected()).toBe(false);
    const token = tokenOf(listener.proxyUrl);
    const received = await exchange(
      listener.port,
      [connectRequest('pypi.org', token), 'PING\r\n'],
      has('upstream:PING'),
    );
    expect(received.toString('latin1')).toMatch(/^HTTP\/1\.1 200 Connection Established/);
    expect(listener.connected()).toBe(true);
    expect(dialer.dialled).toEqual(['pypi.org:443']);
    expect(listener.blockedHosts()).toEqual([]);
  });

  it('L08 AC 24: a client that has said everything still hears the answer', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const token = tokenOf(listener.proxyUrl);
    const greeting = Buffer.from([5, 1, 2, 1, 4, ...Buffer.from('koda'), token.length]);
    const target = Buffer.from([5, 1, 0, 3, 8, ...Buffer.from('pypi.org'), 1, 187]);
    for (const request of [
      `${connectRequest('pypi.org', token)}PING\r\n`,
      Buffer.concat([greeting, Buffer.from(token), target, Buffer.from('PING\r\n')]),
    ]) {
      const client = connect({ host: '127.0.0.1', port: listener.port, allowHalfOpen: true });
      client.end(request);
      const received: Buffer[] = [];
      client.on('data', (chunk: Buffer) => received.push(chunk));
      await once(client, 'end');
      expect(Buffer.concat(received).toString('latin1')).toContain('upstream:PING');
    }
  });

  it('L09 §5.11: an open tunnel may be silent, a client that asks for nothing may not', async () => {
    const listener = await build(fakePolicy({ allowed: ['pypi.org'] }), 100).open({
      runId: RUN,
      agentId: AGENT,
    });
    const at = { host: '127.0.0.1', port: listener.port };
    const [silent, tunnel] = [connect(at), connect(at)];
    tunnel.write(connectRequest('pypi.org', tokenOf(listener.proxyUrl)));
    await once(tunnel, 'data');
    await once(silent, 'close');
    await new Promise<void>((resolve) => void realClock.setTimer(200, resolve));
    tunnel.write('PING\r\n');
    expect(String((await once(tunnel, 'data'))[0])).toContain('upstream:PING');
    tunnel.destroy();
  });

  it('L08 AC 24: a group that made no connection is not marked', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    await exchange(
      listener.port,
      [connectRequest('evil.test', tokenOf(listener.proxyUrl))],
      has('403'),
    );
    expect(listener.connected()).toBe(false);
  });

  it('L09 AC 26: a non-listed host is refused, listed in blocked_hosts and raises one egress approval', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const token = tokenOf(listener.proxyUrl);
    for (let i = 0; i < 2; i += 1) {
      const received = await exchange(
        listener.port,
        [connectRequest('evil.test', token)],
        has('\r\n\r\n'),
      );
      expect(received.toString('latin1')).toMatch(/^HTTP\/1\.1 403 Forbidden/);
      expect(received.toString('latin1')).toContain('X-Proxy-Error: blocked-by-koda');
    }
    expect(listener.blockedHosts()).toEqual(['evil.test']);
    expect(events.blockedEvents).toEqual([{ host: 'evil.test', reason: 'not_allowed' }]);
    expect(approvals.raised).toEqual([{ host: 'evil.test', hostClass: 'write-capable' }]);
    expect(dialer.dialled).toEqual([]);
  });

  it('a write-capable host in a fetch-only run is refused write_on_fetch_only', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    await exchange(
      listener.port,
      [connectRequest('github.com', tokenOf(listener.proxyUrl))],
      has('403'),
    );
    expect(events.blockedEvents).toEqual([{ host: 'github.com', reason: 'write_on_fetch_only' }]);
    expect(approvals.raised).toEqual([{ host: 'github.com', hostClass: 'write-capable' }]);
  });

  it('with the kill switch engaged a connection is refused and no approval is raised', async () => {
    const listener = await build(fakePolicy({ allowed: ['pypi.org'], killed: true })).open({
      runId: RUN,
      agentId: AGENT,
    });
    await exchange(
      listener.port,
      [connectRequest('pypi.org', tokenOf(listener.proxyUrl))],
      has('403'),
    );
    expect(events.blockedEvents).toEqual([{ host: 'pypi.org', reason: 'killed' }]);
    expect(approvals.raised).toEqual([]);
  });

  it('a connection without, or with a wrong, or with a closed listener token gets 407', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const token = tokenOf(listener.proxyUrl);
    for (const sent of [null, 'not-a-token']) {
      const received = await exchange(
        listener.port,
        [connectRequest('pypi.org', sent)],
        has('\r\n\r\n'),
      );
      expect(received.toString('latin1')).toMatch(/^HTTP\/1\.1 407/);
    }
    await listener.close();
    const after = await exchange(
      listener.port,
      [connectRequest('pypi.org', token)],
      has('\r\n\r\n'),
    );
    expect(after.toString('latin1')).toMatch(/^HTTP\/1\.1 407/);
    expect(dialer.dialled).toEqual([]);
  });

  it('each listener has its own 128-bit token and attribution', async () => {
    const proxyUnderTest = build();
    const a = await proxyUnderTest.open({ runId: RUN, agentId: AGENT });
    const b = await proxyUnderTest.open({
      runId: 'run_01JM0CK0000000000000000002',
      agentId: AGENT,
    });
    expect(a.port).toBe(b.port);
    expect(tokenOf(a.proxyUrl)).not.toBe(tokenOf(b.proxyUrl));
    expect(Buffer.from(tokenOf(a.proxyUrl), 'base64url')).toHaveLength(16);
    await exchange(a.port, [connectRequest('evil.test', tokenOf(a.proxyUrl))], has('403'));
    expect(a.blockedHosts()).toEqual(['evil.test']);
    expect(b.blockedHosts()).toEqual([]);
  });

  it('forwards a plain-HTTP request in origin form without the proxy credentials', async () => {
    await useSite();
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const token = tokenOf(listener.proxyUrl);
    const answer = await exchange(
      listener.port,
      [
        `GET http://pypi.org/simple/x?y=1 HTTP/1.1\r\nHost: attacker-on-same-cdn.example\r\n` +
          `Accept: */*\r\nConnection: x-hop\r\nX-Hop: 1\r\n` +
          `Proxy-Authorization: ${basic(token)}\r\nProxy-Connection: keep-alive\r\n\r\n`,
      ],
      has('ok'),
    );
    expect(answer.toString()).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    const head = upstream.received.join('');
    expect(head).toMatch(/^GET \/simple\/x\?y=1 HTTP\/1\.1\r\nHost: pypi\.org\r\n/);
    expect(head).toContain('Accept: */*\r\n');
    expect(head).not.toMatch(/proxy-authorization|proxy-connection|x-hop|attacker/i);
    expect(head).not.toContain(token);
    expect(dialer.dialled).toEqual(['pypi.org:80']);
    expect(listener.connected()).toBe(true);
  });

  it('forwards the body of a plain-HTTP request, with a length and in chunks', async () => {
    await useSite();
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const head = (more: string) =>
      `POST http://pypi.org/up HTTP/1.1\r\nHost: pypi.org\r\n${more}\r\n` +
      `Proxy-Authorization: ${basic(tokenOf(listener.proxyUrl))}\r\n\r\n`;
    await exchange(listener.port, [`${head('Content-Length: 5')}hello`], has('ok'));
    expect(upstream.received.join('')).toMatch(/content-length: 5\r\n[\s\S]*\r\n\r\nhello$/i);
    upstream.received.length = 0;
    const chunks = `${head('Transfer-Encoding: chunked')}5\r\nworld\r\n0\r\n\r\n`;
    await exchange(listener.port, [chunks], has('ok'));
    expect(upstream.received.join('')).toMatch(/transfer-encoding: chunked[\s\S]*world/i);
  });

  it('L09 §5.11: a second request on one connection never hands the credentials to the first site', async () => {
    await useSite();
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const token = tokenOf(listener.proxyUrl);
    const get = (url: string) =>
      `GET ${url} HTTP/1.1\r\nHost: x\r\nProxy-Authorization: ${basic(token)}\r\n\r\n`;
    const answer = await exchange(
      listener.port,
      [get('http://pypi.org/a'), get('http://evil.test/private') + get('http://pypi.org/b')],
      (received) => (received.toString('latin1').match(/HTTP\/1/g) ?? []).length === 3,
    );
    const told = upstream.received.join('');
    expect(told).not.toMatch(/proxy-authorization|evil\.test|private/i);
    expect(told).toContain('GET /b HTTP/1.1\r\n');
    // Each request is judged by itself.
    expect(answer.toString().match(/HTTP\/1\.1 \d+/g)).toEqual([
      'HTTP/1.1 200',
      'HTTP/1.1 403',
      'HTTP/1.1 200',
    ]);
    expect(listener.blockedHosts()).toEqual(['evil.test']);
  });

  it('closing a listener cuts its open tunnels', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const token = tokenOf(listener.proxyUrl);
    const tunnel = exchange(listener.port, [connectRequest('pypi.org', token)], () => false);
    await new Promise<void>((resolve) => {
      const check = () =>
        upstream.received.length >= 0 && listener.connected() ? resolve() : setImmediate(check);
      check();
    });
    await listener.close();
    const received = await tunnel;
    expect(received.toString('latin1')).toMatch(/^HTTP\/1\.1 200/);
  });
});

describe('egress proxy SOCKS5 (L09 §5.11)', () => {
  const greeting = Buffer.from([0x05, 0x01, 0x02]);
  const auth = (token: string) =>
    Buffer.concat([
      Buffer.from([0x01, 4]),
      Buffer.from('koda'),
      Buffer.from([Buffer.byteLength(token)]),
      Buffer.from(token),
    ]);
  const connectTo = (host: string, port: number) =>
    Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, host.length]),
      Buffer.from(host),
      Buffer.from([port >> 8, port & 0xff]),
    ]);

  it('L08 AC 24: an allowed SOCKS CONNECT with credentials tunnels and marks the group', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const received = await exchange(
      listener.port,
      [greeting, auth(tokenOf(listener.proxyUrl)), connectTo('pypi.org', 443), 'HELLO\r\n'],
      has('upstream:HELLO'),
    );
    expect([...received.subarray(0, 4)]).toEqual([0x05, 0x02, 0x01, 0x00]);
    expect(received[5]).toBe(0x00);
    expect(listener.connected()).toBe(true);
    expect(dialer.dialled).toEqual(['pypi.org:443']);
  });

  it('L09 AC 26: a non-listed host is refused with "not allowed by ruleset" and recorded', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const received = await exchange(
      listener.port,
      [greeting, auth(tokenOf(listener.proxyUrl)), connectTo('evil.test', 22)],
      (r) => r.length >= 14,
    );
    expect(received[5]).toBe(0x02);
    expect(listener.blockedHosts()).toEqual(['evil.test']);
    expect(approvals.raised).toEqual([{ host: 'evil.test', hostClass: 'write-capable' }]);
  });

  it('refuses a client that offers no username/password method, or a wrong token', async () => {
    const listener = await build().open({ runId: RUN, agentId: AGENT });
    const noAuth = await exchange(
      listener.port,
      [Buffer.from([0x05, 0x01, 0x00])],
      (r) => r.length >= 2,
    );
    expect([...noAuth]).toEqual([0x05, 0xff]);
    const wrong = await exchange(
      listener.port,
      [greeting, auth('wrong-token'), connectTo('pypi.org', 443)],
      (r) => r.length >= 14,
    );
    expect(wrong[5]).toBe(0x02);
    expect(dialer.dialled).toEqual([]);
  });
});

describe('upstream address check', () => {
  it('adv-m3 guardrails #11: refuses private, loopback, link-local, metadata, multicast and reserved answers in every spelling', () => {
    const none = new Set<string>();
    for (const denied of [
      '127.0.0.1',
      '::1',
      '169.254.169.254',
      '0.0.0.0',
      '224.0.0.1',
      'fe80::1',
      '::ffff:127.0.0.1',
      'nonsense',
      '10.0.0.1',
      '172.16.5.4',
      '192.168.1.1',
      '100.64.0.1',
      '168.63.129.16',
      '100.100.100.200',
      '240.0.0.1',
      'fc00::1',
      'fd12:3456::1',
      'fd00:ec2::254',
      '::ffff:192.168.1.1',
      '::ffff:c0a8:101',
      '0:0:0:0:0:ffff:c0a8:101',
      '0:0:0:0:0:0:10.0.0.1',
      '0064:ff9b:0:0:0:0:a9fe:a9fe',
      '::ffff:169.254.169.254',
      '::10.0.0.1',
      '64:ff9b::192.168.1.1',
      '64:ff9b::a9fe:a9fe',
      '2002:c0a8:101::1',
      '2001:0:4136:e378::1',
    ]) {
      expect(isDeniedAddress(denied, none), denied).toBe(true);
    }
    for (const kept of ['93.184.216.34', '2606:4700::1111', '64:ff9b::5db8:d822']) {
      expect(isDeniedAddress(kept, none), kept).toBe(false);
    }
  });

  it("refuses this host's own interface addresses", () => {
    expect(isDeniedAddress('93.184.216.34', new Set(['93.184.216.34']))).toBe(true);
    expect(isDeniedAddress('64:ff9b::5db8:d822', new Set(['93.184.216.34']))).toBe(true);
  });
});

it('L15 AC 31: sandboxed peers share the port but no run grants, approvals or host lists', async () => {
  const policy = fakePolicy({ allowed: ['pypi.org'] });
  let killed = false;
  const egress = build({ ...policy, killEngaged: () => killed });
  const hosts = ['Allowed.test'];
  const opening = egress.openMcp({ serverId: 'mcp_a', hosts });
  hosts.push('pypi.org');
  const peer = await opening;
  const other = await egress.openMcp({ serverId: 'mcp_b', hosts: [] });
  expect(other.port).toBe(peer.port);
  const request = (host: string, url: string) =>
    exchange(peer.port, [connectRequest(host, tokenOf(url))], has('\r\n\r\n'));
  for (const host of ['pypi.org', 'evil.allowed.test', 'allowed.test.example']) {
    expect(String(await request(host, peer.proxyUrl))).toContain('403');
  }
  expect(String(await request('allowed.test', other.proxyUrl))).toContain('403');
  expect(String(await request('allowed.test', peer.proxyUrl))).toContain(
    '200 Connection Established',
  );
  expect(dialer.dialled).toEqual(['allowed.test:443']);
  killed = true;
  expect(String(await request('allowed.test', peer.proxyUrl))).toContain('403');
  expect(approvals.raised).toEqual([]);
  expect(events.blockedEvents).toEqual([]);
  await peer.close();
  expect(String(await request('allowed.test', peer.proxyUrl))).toContain('407');
});
