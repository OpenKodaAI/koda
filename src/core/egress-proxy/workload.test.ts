import { createServer, request, Agent } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { sample } from '../../../test/fixtures/timing';
import { testKernel } from '../kernel/testing';
import { createBrowserDialer } from './browser-dialer';
import { createBrowserEgress } from './browser';
import { randomToken } from './index';
import { basic } from './testing';

/**
 * Run with KODA_COMPUTER_BENCH=local. What the listener of a browser adds to one request (L23 §8):
 * the same request to the same site, with and without it, one after the other.
 */
describe.runIf(process.env['KODA_COMPUTER_BENCH'] === 'local')('browser proxy (L23 §8)', () => {
  it('adds little to a request', async () => {
    const body = 'x'.repeat(32 * 1024);
    const site = createServer((_, answer) => answer.end(body));
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    const { port } = site.address() as AddressInfo;
    const real = createBrowserDialer();
    const listener = await createBrowserEgress({
      dialer: {
        resolve: () => Promise.resolve(['93.184.1.1']),
        connect: () => real.connect('127.0.0.1', port),
      },
      events: { blocked: () => undefined },
      killEngaged: () => false,
      ownPorts: () => [],
      ownAddresses: () => new Set(),
      token: randomToken,
      logger: testKernel().logger,
    }).openBrowser({ contextId: 'ctx', allowPrivate: () => false });
    const sign = { 'Proxy-Authorization': basic(listener.password, listener.username) };

    const get = (through: boolean, agent: Agent | false) =>
      new Promise<number>((resolve, reject) => {
        const target = through
          ? { port: listener.port, path: 'http://site.test/', headers: sign }
          : { port, path: '/' };
        request({ host: '127.0.0.1', agent, ...target }, (answer) => {
          let size = 0;
          answer.on('data', (chunk: Buffer) => (size += chunk.length));
          answer.on('end', () => resolve(size));
        })
          .on('error', reject)
          .end();
      });

    const kept = [true, false].map(() => new Agent({ keepAlive: true, maxSockets: 1 }));
    expect(await get(true, false)).toBe(body.length);
    const rows = {
      'new connection, direct': await sample(200, () => get(false, false)),
      'new connection, listener': await sample(200, () => get(true, false)),
      'open connection, direct': await sample(200, () => get(false, kept[0]!)),
      'open connection, listener': await sample(200, () => get(true, kept[1]!)),
    };
    for (const [name, row] of Object.entries(rows))
      console.warn(`[browser proxy] ${name}`, JSON.stringify(row));
    for (const agent of kept) agent.destroy();
    await listener.close();
    await new Promise((resolve) => site.close(resolve));
  }, 60_000);
});
