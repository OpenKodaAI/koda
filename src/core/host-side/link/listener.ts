import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  KodaError,
  LONGEST_SOCKET,
  ownListener,
  type LinkOptions,
  type Logger,
} from '../../kernel';
import { WIRE_BYTES } from '../../link';
import { createProcInfo } from '../../processes';

/**
 * Where the desktop finds the Core of its host (L24b §2.6, §5.14): `run/core.sock`, or a port of
 * the loopback whose number stands in `run/core.port`. Who connects has proved nothing yet.
 */

/** Connections that have not proved themselves, and those that wait for their turn. */
const MOST_OPEN = 32;

export interface LinkListener {
  close(): void;
}

function runFolder(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  const mine = process.getuid === undefined || stat.uid === process.getuid();
  if (!stat.isDirectory() || !mine)
    throw new KodaError('core.invalid_config', { detail: 'the run folder is not ours' });
  if (process.platform !== 'win32') chmodSync(path, 0o700);
}

function listen(server: Server, at: { path: string } | { host: string; port: number }) {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // The socket is ours alone from its first moment.
    const before = process.umask(0o177);
    try {
      server.listen(at, () => {
        server.off('error', reject);
        resolve();
      });
    } finally {
      process.umask(before);
    }
  });
}

/** Written under another name first, so nobody reads half of it. */
function place(path: string, words: readonly (number | string)[]): void {
  writeFileSync(`${path}.tmp`, `${words.join(' ')}\n`, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export async function listenForDesktop(
  options: LinkOptions,
  deps: { accept(ws: WebSocket): Promise<void>; logger: Logger },
): Promise<LinkListener> {
  const { socket } = options;
  const folder = dirname(socket);
  const files = { pid: join(folder, 'core.pid'), port: join(folder, 'core.port') };
  runFolder(folder);
  // The lock of the data folder is ours, so whoever left these is gone.
  const clear = () => {
    for (const path of [socket, files.pid, files.port]) rmSync(path, { force: true });
  };
  clear();

  const server = ownListener(createServer((_request, response) => response.writeHead(404).end()));
  const wss = new WebSocketServer({ server, maxPayload: WIRE_BYTES, perMessageDeflate: false });
  // Without a listener an error of the server, which it also tells here, ends the process.
  wss.on('error', (error) => deps.logger.warn('the link listener reported an error', { error }));
  wss.on('connection', (ws) => {
    if (wss.clients.size > MOST_OPEN) return ws.terminate();
    ws.on('error', () => undefined);
    void deps.accept(ws);
  });

  let port: number | undefined;
  const onPort = async () => {
    await listen(server, { host: '127.0.0.1', port: 0 });
    const address = server.address();
    port = typeof address === 'object' && address ? address.port : undefined;
  };
  // On Windows Node knows named pipes and no sockets with a path (R5070).
  if (
    options.loopback ||
    process.platform === 'win32' ||
    Buffer.byteLength(socket) > LONGEST_SOCKET
  )
    await onPort();
  else await listen(server, { path: socket });
  const began = createProcInfo().startTime(process.pid) ?? 0;
  if (port !== undefined) place(files.port, [port, process.pid, began]);
  place(files.pid, [process.pid, began]);
  return {
    close() {
      clear();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
