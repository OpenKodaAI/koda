import { connect, createServer } from 'node:net';
import type { Duplex } from 'node:stream';
import { KodaError, ownListener } from '../../../kernel';
import type { HostLink } from '../../ports';
import { Pipes } from '../transport';
import { joining, offline, openSession } from './commands';
import type { Master } from './master';
import { runTool, spawnTool, type SystemClient } from './tools';

/** Ways through the host and from it, over the connection of the user's `ssh` (L24b §5.2). */

const LOOPBACK = '127.0.0.1';

/** Asks the connection for one forward. It is Koda's own, so the option that clears them is out. */
async function control(master: Master, client: SystemClient, args: readonly string[]) {
  const { folder } = master;
  return runTool(client, 'ssh', ['-F', 'none', '-S', folder.control, ...args, 'koda']);
}

export function forwardsOf(
  master: Master,
  client: SystemClient,
): Pick<HostLink, 'dial' | 'listen'> {
  const { folder, isOpen } = master;
  let count = 0;
  const local = () => folder.path(`s${(count += 1)}`);

  /** A socket of the host has no other way than one of this computer in front of it. */
  async function dialSocket(socketPath: string): Promise<Duplex> {
    const here = local();
    const way = ['-L', `${here}:${colons(socketPath)}`];
    const { code } = await control(master, client, ['-O', 'forward', ...way]);
    if (code !== 0) throw isOpen() ? new KodaError('host.forwarding_denied') : offline();
    const socket = connect(here);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', () => reject(new KodaError('host.unreachable')));
      });
    } finally {
      // Nobody else comes through it. A connection that stands is not cut by this.
      void control(master, client, ['-O', 'cancel', ...way]).catch(() => undefined);
    }
    socket.on('error', () => undefined);
    return socket;
  }

  return {
    async dial(to, signal) {
      if (!isOpen()) throw offline();
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      if ('socketPath' in to) return dialSocket(to.socketPath);
      const host = to.host.includes(':') ? `[${to.host}]` : to.host;
      const child = await openSession(master, (log) =>
        spawnTool(client, 'ssh', [...joining(folder, log), '-W', `${host}:${to.port}`, 'koda'], {
          stdin: 'pipe',
        }),
      ).catch((error: unknown) => {
        if (error instanceof KodaError) throw error;
        throw new KodaError(master.prohibited() ? 'host.forwarding_denied' : 'host.unreachable');
      });
      const { stdin, stdout } = child;
      if (!stdin || !stdout) throw offline();
      child.stderr?.resume();
      const stream = new Pipes(stdin, stdout);
      stream.on('error', () => undefined);
      stream.once('close', () => child.kill());
      if (!signal?.aborted) return stream;
      stream.destroy();
      throw new KodaError('rpc.cancelled');
    },

    async listen(at, accept) {
      if (!isOpen()) throw offline();
      const here = local();
      // A program of the host may stop sending and still wait for the answer.
      const server = createServer({ allowHalfOpen: true }, (socket) => {
        socket.on('error', () => undefined);
        accept(socket);
      });
      ownListener(server);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(here, resolve);
      });
      const way = (from: string) => ['-R', `${from}:${here}`];
      const asked = 'socketPath' in at ? colons(at.socketPath) : `${LOOPBACK}:${at.port}`;
      const { code, stdout } = await control(master, client, ['-O', 'forward', ...way(asked)]);
      if (code !== 0) {
        server.close();
        throw isOpen() ? new KodaError('host.forwarding_denied') : offline();
      }
      const port = 'port' in at ? at.port || Number(/^\d+$/m.exec(stdout)?.[0] ?? 0) : null;
      return {
        port,
        async close() {
          server.close();
          if (!isOpen()) return;
          const bound = port === null ? asked : `${LOOPBACK}:${port}`;
          await control(master, client, ['-O', 'cancel', ...way(bound)]).catch(() => undefined);
        },
      };
    },
  };
}

/** `ssh` parts the two ends of a forward at a colon. */
const colons = (path: string) => path.replaceAll('\\', '\\\\').replaceAll(':', '\\:');
