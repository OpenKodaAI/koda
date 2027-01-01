import { rm } from 'node:fs/promises';
import { createServer, type AddressInfo, type Server } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Connection } from 'ssh2';

/** Both ends of a forwarded connection. A reset has no end of the stream, and `pipe` waits for one. */
export function tie(channel: Duplex, socket: Duplex): void {
  for (const [side, other] of [
    [channel, socket],
    [socket, channel],
  ] as const) {
    side.on('error', () => undefined);
    side.on('close', () => void other.end());
  }
  channel.pipe(socket).pipe(channel);
}

/** Listeners that a client asks for (`tcpip-forward` and the one for sockets), with their end. */
export function createListeners(client: Connection) {
  const open = new Map<string, Server>();
  client.once('close', () => {
    for (const server of open.values()) server.close();
  });

  const join = (socket: Duplex) => (error: Error | undefined, up: Duplex) => {
    if (error) return void socket.destroy();
    tie(up, socket);
  };

  return {
    tcp(address: string, port: number, bound: (port: number) => void, refuse: () => void): void {
      const server = createServer((socket) => {
        const own = (server.address() as AddressInfo).port;
        client.forwardOut(address, own, '127.0.0.1', socket.remotePort ?? 0, join(socket));
      });
      server.once('error', refuse);
      server.listen(port, '127.0.0.1', () => {
        const own = (server.address() as AddressInfo).port;
        open.set(`tcp:${own}`, server);
        bound(own);
      });
    },
    socket(path: string, bound: () => void, refuse: () => void): void {
      const server = createServer((socket) =>
        client.openssh_forwardOutStreamLocal(path, join(socket)),
      );
      server.once('error', refuse);
      server.listen(path, () => {
        open.set(`socket:${path}`, server);
        bound();
      });
    },
    /** OpenSSH leaves the file of a socket behind. */
    async cancel(at: string): Promise<boolean> {
      const server = open.get(at);
      if (!server) return false;
      open.delete(at);
      server.close();
      // A named pipe of Windows is no file, and it is gone with its server.
      if (at.startsWith('socket:') && process.platform !== 'win32')
        await rm(at.slice('socket:'.length), { force: true });
      return true;
    },
  };
}
