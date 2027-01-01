import { once } from 'node:events';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { TEST_TLS } from '../../test/fake-provider-http';

/** A push service. The Core finds it at a public address that ends here (`this-computer.mjs`). */
export async function pushService() {
  const pushed: Buffer[] = [];
  const server = createServer({ key: TEST_TLS.key, cert: TEST_TLS.cert }, (incoming, answer) => {
    const parts: Buffer[] = [];
    incoming.on('data', (part: Buffer) => parts.push(part));
    incoming.on('end', () => {
      pushed.push(Buffer.concat(parts));
      answer.writeHead(201).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    pushed,
    port: (server.address() as AddressInfo).port,
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
