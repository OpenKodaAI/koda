import { expect, it, onTestFinished } from 'vitest';
import { testKernel } from '../kernel/testing';
import { createBrowserEgress } from './browser';
import { createBrowserDialer } from './browser-dialer';
import { randomToken } from './index';
import { createEgressProxy } from './server';
import {
  basic,
  exchange,
  fakePolicy,
  loopbackDialer,
  rawSite,
  recordingApprovals,
  recordingEvents,
  tokenOf,
} from './testing';

/** Each opens a way out for one client and gives its port and the credentials. */
const WAYS_OUT = {
  async command(port: number) {
    const proxy = createEgressProxy({
      policy: fakePolicy({ allowed: ['site.test'], writeCapable: [] }),
      approvals: recordingApprovals(),
      events: recordingEvents(),
      dialer: loopbackDialer(port),
      token: randomToken,
      logger: testKernel().logger,
    });
    onTestFinished(() => proxy.close());
    const listener = await proxy.open({
      runId: 'run_01JM0CK0000000000000000001',
      agentId: 'agt_01JM0CK0000000000000000001',
    });
    return { port: listener.port, credentials: basic(tokenOf(listener.proxyUrl)) };
  },
  async browser(port: number) {
    const real = createBrowserDialer();
    const egress = createBrowserEgress({
      dialer: {
        resolve: () => Promise.resolve(['93.184.1.1']),
        connect: () => real.connect('127.0.0.1', port),
      },
      events: { blocked: () => undefined },
      killEngaged: () => false,
      ownPorts: () => [],
      ownAddresses: () => new Set<string>(),
      token: randomToken,
      logger: testKernel().logger,
    });
    const listener = await egress.openBrowser({ contextId: 'c', allowPrivate: () => false });
    onTestFinished(() => listener.close());
    return { port: listener.port, credentials: basic(listener.password, listener.username) };
  },
};

const BODY = 'Content-Length: 2\r\n\r\nok';
const ANSWERS: Record<string, [site: string, client: RegExp]> = {
  'a reason with a control character': [`200 O\x01K\r\n${BODY}`, /^HTTP\/1\.1 200 OK\r\n.*ok$/s],
  'a reason that is no text': [`200 \xff\xfe\r\n${BODY}`, /^HTTP\/1\.1 200 OK\r\n.*ok$/s],
  'a reason of its own': [`200 Fine\r\n${BODY}`, /^HTTP\/1\.1 200 Fine\r\n.*ok$/s],
  'the number 099': [`099 Low\r\n${BODY}`, /^HTTP\/1\.1 502 /],
  'the number 000': [`000 Zero\r\n${BODY}`, /^HTTP\/1\.1 502 /],
  'a header with a control character': [`200 OK\r\nX-A: a\x01b\r\n${BODY}`, /^HTTP\/1\.1 502 /],
  'an upgrade that nobody asked for': [
    '101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n',
    /^HTTP\/1\.1 502 /,
  ],
};

for (const [way, open] of Object.entries(WAYS_OUT))
  it.each(Object.entries(ANSWERS))(
    `L09 §5.11: the ${way} gets an answer after %s, and the Core goes on`,
    async (_, [answer, expected]) => {
      const site = await rawSite(`HTTP/1.1 ${answer}`);
      onTestFinished(() => site.close());
      const { port, credentials } = await open(site.port);
      const received = await exchange(
        port,
        [
          `GET http://site.test/ HTTP/1.1\r\nHost: site.test\r\nProxy-Authorization: ${credentials}\r\n\r\n`,
        ],
        (bytes) => expected.test(bytes.toString('latin1')),
      );
      expect(received.toString('latin1')).toMatch(expected);
    },
  );
