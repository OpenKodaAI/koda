import { lookup } from 'node:dns/promises';
import { connect, isIP, type Socket } from 'node:net';
import type { BrowserDialer } from './ports';

/** The real names and sockets of a browser. `localhost` never goes to a name server (RFC 6761). */
export function createBrowserDialer(): BrowserDialer {
  return {
    async resolve(host) {
      if (isIP(host)) return [host];
      if (host === 'localhost' || host.endsWith('.localhost')) return ['127.0.0.1', '::1'];
      return (await lookup(host, { all: true, verbatim: true })).map((answer) => answer.address);
    },
    connect: (address, port) =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect({ host: address, port });
        socket.once('connect', () => {
          socket.off('error', reject);
          resolve(socket);
        });
        socket.once('error', reject);
      }),
  };
}
