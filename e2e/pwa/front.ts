import { once } from 'node:events';
import { createReadStream, existsSync } from 'node:fs';
import { request, type IncomingMessage } from 'node:http';
import { createServer } from 'node:https';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { TEST_TLS } from '../../test/fake-provider-http';

/** The tunnel of a person in front of the Core: it has the certificate, and passes all on. */
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
};

export async function tunnelFront() {
  let corePort = 0;
  let shell: string | undefined;
  const asked: string[] = [];
  const sockets = new Set<Socket>();
  const fileOf = (path: string) => {
    if (shell === undefined) return undefined;
    const name = ['/', '/pair'].includes(path) ? 'index.html' : path.slice(1);
    const file = join(shell, name);
    return existsSync(file) ? { file, type: TYPES[name.split('.').at(-1) ?? ''] } : undefined;
  };
  const server = createServer({ key: TEST_TLS.key, cert: TEST_TLS.cert }, (incoming, answer) => {
    const { method, url = '/', headers } = incoming;
    asked.push(url);
    const own = fileOf(url.split('?')[0] ?? '/');
    const target = { host: '127.0.0.1', port: corePort, method, headers };
    const onward = request({ ...target, path: own ? '/' : url }, (from) => {
      if (!own) {
        answer.writeHead(from.statusCode ?? 502, from.headers);
        return from.pipe(answer);
      }
      // The headers of the Core with the file of another build.
      from.resume();
      const { 'content-length': _, etag: __, ...rest } = from.headers;
      answer.writeHead(200, { ...rest, ...(own.type ? { 'content-type': own.type } : {}) });
      return createReadStream(own.file).pipe(answer);
    });
    onward.on('error', () => answer.destroy());
    incoming.pipe(onward);
  });
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (incoming: IncomingMessage, outer: Duplex, head: Buffer) => {
    const inner = connect(corePort, '127.0.0.1', () => {
      const lines = [`GET ${incoming.url ?? '/'} HTTP/1.1`];
      const { rawHeaders } = incoming;
      for (let at = 0; at < rawHeaders.length; at += 2)
        lines.push(`${rawHeaders[at] ?? ''}: ${rawHeaders[at + 1] ?? ''}`);
      inner.write(`${lines.join('\r\n')}\r\n\r\n`);
      inner.write(head);
      inner.pipe(outer).pipe(inner);
    });
    for (const end of [inner, outer])
      end.on('error', () => void (inner.destroy(), outer.destroy()));
    outer.once('close', () => inner.destroy());
    inner.once('close', () => outer.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    origin: `https://${TEST_TLS.host}:${port.toString()}`,
    /** The addresses of all requests that arrived. */
    asked,
    leadTo: (next: number) => void (corePort = next),
    /** The shell of another build from here on. */
    serve: (folder: string | undefined) => void (shell = folder),
    /** Every line that is open now breaks. */
    cut() {
      for (const socket of sockets) socket.destroy();
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, 'close');
    },
  };
}
export type Front = Awaited<ReturnType<typeof tunnelFront>>;
