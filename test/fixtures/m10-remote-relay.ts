import { connect as connectTls } from 'node:tls';
import { once } from 'node:events';
import type { IncomingHttpHeaders } from 'node:http';
import { request } from 'node:https';
import { TEST_TLS } from '../fake-provider-http/tunnel';
import { systemClock, type Clock } from '../../packages/relay/src/clock';
import { createLog } from '../../packages/relay/src/log';
import { startRelay } from '../../packages/relay/src/server';
import type { ConnectTls } from '../../src/core/remote';

/** The real relay on 127.0.0.1, behind a name that only these tests know. */

/** Goes to this computer, and checks the certificate for the name as every other client does. */
export const toThisComputer: ConnectTls = async ({ host, port }, signal) => {
  const socket = connectTls({
    host: '127.0.0.1',
    port,
    servername: host,
    ca: TEST_TLS.cert,
  });
  const stop = () => void socket.destroy();
  signal.addEventListener('abort', stop, { once: true });
  await once(socket, 'secureConnect');
  signal.removeEventListener('abort', stop);
  return socket;
};
export const relayUrl = (port: number) => `https://${TEST_TLS.host}:${port.toString()}`;

export async function testRelay(rooms: readonly string[], port = 0, clock: Clock = systemClock) {
  const lines: string[] = [];
  const log = createLog(clock, (line) => lines.push(line));
  const relay = await startRelay({
    host: '127.0.0.1',
    port,
    certificate: { key: TEST_TLS.key, cert: TEST_TLS.cert },
    rooms,
    shell: { file: () => undefined, files: 0 },
    clock,
    log,
  });
  return {
    port: relay.port,
    url: relayUrl(relay.port),
    ca: TEST_TLS.cert,
    /** Everything that it said about itself. */
    said() {
      log.flush();
      return lines.join('\n');
    },
    close: () => relay.close(),
  };
}
export type TestRelay = Awaited<ReturnType<typeof testRelay>>;

export interface Answered {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}
/** A vendor or a browser outside of Koda. Rejects when nobody answers. */
export function ask(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
): Promise<Answered> {
  return new Promise((resolve, reject) => {
    const { method = 'POST', headers, body } = options;
    const target = { host: '127.0.0.1', port, servername: TEST_TLS.host, ca: TEST_TLS.cert };
    const sent = request(
      { ...target, method, path, agent: false, headers: { host: TEST_TLS.host, ...headers } },
      (answer) => {
        const parts: Buffer[] = [];
        answer.on('data', (part: Buffer) => parts.push(part));
        answer.on('end', () => {
          const { statusCode: status = 0, headers: got } = answer;
          resolve({ status, headers: got, body: Buffer.concat(parts) });
        });
      },
    );
    sent.on('error', reject);
    sent.end(body);
  });
}
