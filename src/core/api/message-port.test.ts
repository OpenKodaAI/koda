import { MessageChannel } from 'node:worker_threads';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/message-port';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { createPortServer } from './message-port';
import { openTestCore } from './testing';

let t: ReturnType<typeof openTestCore>;
beforeEach(() => {
  t = openTestCore();
});
afterEach(() => t.close());

function connect() {
  const { port1, port2 } = new MessageChannel();
  createPortServer(t.core).attach(port1, { principal: 'local-desktop', clientId: 'c1' });
  port2.start();
  const client: KodaClient = createORPCClient(new RPCLink({ port: port2 }));
  return { client, close: () => port2.close() };
}

describe('message-port transport', () => {
  it('serves calls, errors and streams over a port', async () => {
    const { client, close } = connect();
    await expect(client.system.info({})).resolves.toMatchObject({ coreVersion: '9.9.9-test' });

    const error = await client.system.ping({ nonce: 'x'.repeat(100) }).catch(toKodaError);
    expect(error).toMatchObject({ code: 'rpc.invalid_input', retryable: false });

    t.core.settings.set('k', true, 'system');
    const stream = await client.feed.changes({ after: 0 });
    const first = await stream.next();
    expect(first.value).toMatchObject({ type: 'items', cursor: 1 });
    await stream.return?.();
    close();
  });

  it('L01 §3.5: stores client.connected on attach and one client.disconnected on close or detach', async () => {
    const events = () =>
      t.core.db.conn
        .prepare(
          "select name, principal, payload from events where name like 'client.%' order by seq",
        )
        .all()
        .map((row) => {
          const { name, principal, payload } = row as {
            name: string;
            principal: string;
            payload: string;
          };
          return { name, principal, payload: JSON.parse(payload) as unknown };
        });
    const server = createPortServer(t.core);
    const desktop = new MessageChannel();
    server.attach(desktop.port1, { principal: 'local-desktop', clientId: 'w1' });
    const bridge = new MessageChannel();
    server.attach(bridge.port1, { principal: 'system', clientId: 'sys' });
    server.detach('sys');
    desktop.port2.close();
    await new Promise((resolve) => setImmediate(resolve));
    server.detach('w1');
    bridge.port2.close();
    expect(events()).toEqual([
      {
        name: 'client.connected',
        principal: 'local-desktop',
        payload: { clientId: 'w1', principal: 'local-desktop', kind: 'desktop' },
      },
      {
        name: 'client.connected',
        principal: 'system',
        payload: { clientId: 'sys', principal: 'system', kind: 'bridge' },
      },
      {
        name: 'client.disconnected',
        principal: 'system',
        payload: { clientId: 'sys', principal: 'system', kind: 'bridge' },
      },
      {
        name: 'client.disconnected',
        principal: 'local-desktop',
        payload: { clientId: 'w1', principal: 'local-desktop', kind: 'desktop' },
      },
    ]);
  });
});
