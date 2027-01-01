import { once } from 'node:events';
import { request, type IncomingMessage } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { TEST_TLS } from '../fake-provider-http/tunnel';

/**
 * The reverse proxy of a person in front of a relay that runs `--behind-proxy`. It has the
 * certificate, and it keeps everything that it hands on in both ways: all that the relay ever sees.
 * A WebSocket is opened and closed here, because the bytes on the wire are masked.
 */
export interface Seen {
  kind: 'request' | 'answer' | 'message';
  from: 'outside' | 'relay';
  path: string;
  bytes: Buffer;
}
const text = (message: IncomingMessage) => Buffer.from(message.rawHeaders.join('\n'));
/** What a proxy sets itself. The handshake of a WebSocket belongs to each side. */
const passed = ({ headers, socket }: IncomingMessage) => ({
  ...Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !name.startsWith('sec-websocket') && !['upgrade', 'connection'].includes(name),
    ),
  ),
  'x-forwarded-for': socket.remoteAddress ?? '',
});
const code = (value: number) => (value === 1005 || value === 1006 ? 1000 : value);

export async function relayFront(port: number, relayPort: number) {
  const seen: Seen[] = [];
  const sockets = new Set<Socket>();
  const to = { host: '127.0.0.1', port: relayPort };
  const server = createServer({ key: TEST_TLS.key, cert: TEST_TLS.cert }, (incoming, answer) => {
    const path = incoming.url ?? '';
    const keep = (kind: Seen['kind'], from: Seen['from'], bytes: Buffer) =>
      seen.push({ kind, from, path, bytes });
    keep('request', 'outside', text(incoming));
    const { method } = incoming;
    const onward = request({ ...to, method, path, headers: passed(incoming) }, (from) => {
      keep('answer', 'relay', text(from));
      answer.writeHead(from.statusCode ?? 502, from.headers);
      from.on('data', (part: Buffer) => keep('answer', 'relay', part));
      from.pipe(answer);
    });
    onward.on('error', () => answer.destroy());
    incoming.on('data', (part: Buffer) => keep('request', 'outside', part));
    incoming.pipe(onward);
  });
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.once('close', () => sockets.delete(socket));
  });

  const doors = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  function join(ws: WebSocket, other: WebSocket, path: string, from: Seen['from']) {
    ws.on('error', () => undefined);
    ws.on('message', (data: Buffer, binary) => {
      seen.push({ kind: 'message', from, path, bytes: Buffer.from(data) });
      other.send(data, { binary });
    });
    ws.on('close', (value) => other.close(code(value)));
  }
  server.on('upgrade', (incoming: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = incoming.url ?? '';
    seen.push({ kind: 'request', from: 'outside', path, bytes: text(incoming) });
    const inner = new WebSocket(`ws://127.0.0.1:${relayPort.toString()}${path}`, {
      headers: passed(incoming) as Record<string, string>,
      perMessageDeflate: false,
    });
    inner.on('error', () => socket.destroy());
    inner.once('unexpected-response', (_request, from) => {
      socket.end(`HTTP/1.1 ${String(from.statusCode)} No\r\nConnection: close\r\n\r\n`);
      inner.terminate();
    });
    inner.once('open', () => {
      // Nothing can come before the outside is there: the relay speaks second.
      doors.handleUpgrade(incoming, socket, head, (outer) => {
        join(outer, inner, path, 'outside');
        join(inner, outer, path, 'relay');
      });
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    seen,
    async close() {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, 'close');
    },
  };
}
