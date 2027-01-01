import { chmod } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { LONGEST_SOCKET, ownListener } from '../../kernel';
import type { BridgeEndpoint } from './client';
import { reject } from './proof';

export interface RuntimeForward {
  endpoint: BridgeEndpoint;
  signal: AbortSignal;
  current(): boolean;
  attach(receive: (stream: Duplex) => void): void;
}

const forwarded = new WeakSet<Duplex>();

export async function bindRuntimeEndpoint(
  server: Server,
  { socket, forward }: { socket?: string; forward?: RuntimeForward },
  current: () => boolean,
): Promise<BridgeEndpoint> {
  if (forward) {
    if (socket || !current()) throw reject();
    forward.attach((stream) => {
      if (stream.destroyed || forwarded.has(stream) || !current()) {
        stream.destroy();
        return;
      }
      forwarded.add(stream);
      server.emit('connection', stream);
    });
    return forward.endpoint;
  }
  if (socket && Buffer.byteLength(socket) > LONGEST_SOCKET) throw reject();
  ownListener(server);
  await new Promise<void>((resolve, fail) => {
    server.once('error', fail);
    const ready = () => {
      server.off('error', fail);
      resolve();
    };
    if (socket) server.listen(socket, ready);
    else server.listen(0, '127.0.0.1', ready);
  });
  const address = server.address();
  if (!address) throw reject();
  if (typeof address !== 'string') return { port: address.port };
  await chmod(address, 0o600);
  return { socketPath: address };
}
