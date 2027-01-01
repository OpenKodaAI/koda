import { tracingChannel } from 'node:diagnostics_channel';
import type { Server } from 'node:net';

/**
 * The TCP ports this process listens on (L23 §5.1: a port of Koda is refused to a page). Node says
 * when a server starts to listen, so a new listener of any module counts without a list to keep.
 */
export interface OwnPorts {
  list(): readonly number[];
  stop(): void;
}

function serverOf(message: unknown): Server | null {
  if (typeof message !== 'object' || message === null || !('server' in message)) return null;
  const { server } = message as { server: unknown };
  return typeof server === 'object' && server !== null && 'address' in server
    ? (server as Server)
    : null;
}

export function trackOwnPorts(): OwnPorts {
  const servers = new Set<Server>();
  const channel = tracingChannel('net.server.listen');
  const onListen = (message: unknown) => {
    const server = serverOf(message);
    if (!server || servers.has(server)) return;
    servers.add(server);
    server.once('close', () => servers.delete(server));
  };
  channel.asyncEnd.subscribe(onListen);
  return {
    list: () =>
      [...servers].flatMap((server) => {
        const address = server.address();
        return address && typeof address === 'object' ? [address.port] : [];
      }),
    stop: () => {
      channel.asyncEnd.unsubscribe(onListen);
      servers.clear();
    },
  };
}
