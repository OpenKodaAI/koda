import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { connectFakeOllama, createInProcessClient, openTestCore } from '../testing';

/** L04 §5.7 "cancellable" over the composed Core: `core.stopping` aborts a running pull. */

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer();
});
afterAll(() => server.close());

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => {
  t?.close();
  t = undefined;
});

describe('model pull and core.stopping', () => {
  it('a pull in progress is aborted when the Core stops', async () => {
    t = openTestCore({ safeMode: false }, undefined, {
      ports: { network: { testProviderBase: server.url } },
    });
    const client = createInProcessClient(t.core);
    const { providerId } = await connectFakeOllama(client, server.url);
    server.script('POST', '/api/pull', {
      status: 200,
      chunks: ['{"status":"downloading","total":100,"completed":1}\n'],
      stall: true,
    });
    const { value } = await client.providers.pullModel({ connectionId: providerId, slug: 'big' });
    expect(value.jobId).toMatch(/^job_/);
    // The job runner wakes on the fake clock.
    await expect
      .poll(() => {
        t?.clock.advance(1);
        return server.requests.some((r) => r.path === '/api/pull');
      })
      .toBe(true);
    await expect.poll(() => server.inFlight()).toBe(1);
    t.core.bus.emit('core.stopping', { reason: 'close' });
    await expect.poll(() => server.inFlight()).toBe(0);
  });
});
