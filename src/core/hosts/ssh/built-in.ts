import type { Duplex } from 'node:stream';
import type { ClientChannel } from 'ssh2';
import { KodaError } from '../../kernel';
import type { ExecOptions, HostChannel } from '../ports';
import { RAW_MODES } from '../terminal-rules';
import type { Carrier, SftpSession } from './carrier';
import type { SshConnection } from './connection';

/** What one connection of the built-in client carries. */

const offline = () => new KodaError('host.offline');

/** Its listeners stand before anything else runs: a short command ends in the same packet. */
function channelOf(channel: ClientChannel, connection: SshConnection): HostChannel {
  channel.on('error', () => undefined);
  channel.stderr.on('error', () => undefined);
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    let exit: { code: number | null; signal: string | null } | undefined;
    channel.on('exit', (code: number | null, signal?: string) => {
      exit = { code, signal: signal ? `SIG${signal.replace(/^SIG/, '')}` : null };
    });
    channel.on('close', () => {
      if (exit) resolve(exit);
      else if (connection.isOpen()) resolve({ code: null, signal: null });
      else reject(offline());
    });
  });
  // Whoever does not wait for the end must not bring the Core down.
  exited.catch(() => undefined);
  return {
    stdin: channel,
    stdout: channel,
    stderr: channel.stderr,
    exited,
    resize: (cols, rows) => channel.setWindow(rows, cols, 0, 0),
    close: () => channel.close(),
  };
}

const LOOPBACK = '127.0.0.1';

/**
 * Connections that the host opens towards this computer. `ssh2` has one event for all of them, so
 * each address belongs to one listener.
 */
function createIncoming(connection: SshConnection) {
  const ports = new Map<number, (stream: Duplex) => void>();
  const sockets = new Map<string, (stream: Duplex) => void>();
  const { client } = connection;
  const give = (
    accept: ((stream: Duplex) => void) | undefined,
    take: () => Duplex,
    refuse: () => void,
  ) => {
    if (!accept) return refuse();
    const stream = take();
    stream.on('error', () => undefined);
    accept(stream);
  };
  client.on('tcp connection', ({ destPort }, take, refuse) =>
    give(ports.get(destPort), take, refuse),
  );
  client.on('unix connection', ({ socketPath }, take, refuse) =>
    give(sockets.get(socketPath), take, refuse),
  );
  const denied = () => (connection.isOpen() ? new KodaError('host.forwarding_denied') : offline());

  return async function listen(
    at: { port: number } | { socketPath: string },
    accept: (stream: Duplex) => void,
  ): Promise<{ port: number | null; close(): Promise<void> }> {
    if (!connection.isOpen()) throw offline();
    if ('socketPath' in at) {
      const { socketPath } = at;
      sockets.set(socketPath, accept);
      await new Promise<void>((resolve, reject) =>
        client.openssh_forwardInStreamLocal(socketPath, (error) =>
          error ? reject(denied()) : resolve(),
        ),
      ).catch((error: unknown) => {
        sockets.delete(socketPath);
        throw error;
      });
      return {
        port: null,
        close: () =>
          new Promise((resolve) => {
            sockets.delete(socketPath);
            if (!connection.isOpen()) return resolve();
            client.openssh_unforwardInStreamLocal(socketPath, () => resolve());
          }),
      };
    }
    const port = await new Promise<number>((resolve, reject) =>
      client.forwardIn(LOOPBACK, at.port, (error, bound) =>
        error ? reject(denied()) : resolve(bound || at.port),
      ),
    );
    ports.set(port, accept);
    return {
      port,
      close: () =>
        new Promise((resolve) => {
          ports.delete(port);
          if (!connection.isOpen()) return resolve();
          client.unforwardIn(LOOPBACK, port, () => resolve());
        }),
    };
  };
}

export function carrierOf(connection: SshConnection): Carrier {
  let listen: ReturnType<typeof createIncoming> | undefined;
  return {
    key: connection.key,
    server: connection.server,
    closed: connection.closed,
    isOpen: connection.isOpen,
    end: connection.end,
    start: (command, options, ended) => startCommand(connection, command, options, ended),
    sftp: (ended) => openSftp(connection, ended),
    dial: (to, signal) => dialFrom(connection, to, signal),
    listen(at, accept) {
      listen ??= createIncoming(connection);
      return listen(at, accept);
    },
  };
}

export function openSftp(
  { client, isOpen }: Pick<SshConnection, 'client' | 'isOpen'>,
  ended: () => void,
): Promise<SftpSession> {
  return new Promise((resolve, reject) => {
    if (!isOpen()) return reject(offline());
    client.sftp((error, sftp) => {
      if (error) return reject(isOpen() ? error : offline());
      sftp.on('error', () => undefined);
      sftp.on('close', ended);
      resolve(sftp);
    });
  });
}

function startCommand(
  connection: SshConnection,
  command: string,
  options: Pick<ExecOptions, 'pty' | 'forwardAgent'>,
  ended: () => void,
): Promise<HostChannel> {
  const { client, isOpen } = connection;
  return new Promise((resolve, reject) => {
    if (!isOpen()) return reject(offline());
    const { pty, forwardAgent } = options;
    const settings = {
      // The script of a terminal is its first input. It is neither shown nor cut into lines (§5.6).
      ...(pty ? { pty: { cols: pty.cols, rows: pty.rows, term: pty.term, modes: RAW_MODES } } : {}),
      ...(forwardAgent ? { agentForward: true } : {}),
    };
    client.exec(command, settings, (error, channel) => {
      if (error) return reject(isOpen() ? error : offline());
      channel.on('close', ended);
      resolve(channelOf(channel, connection));
    });
  });
}

/** A way through the host. It is no session, so `MaxSessions` does not count it. */
function dialFrom(
  { client, isOpen }: SshConnection,
  to: { host: string; port: number } | { socketPath: string },
  signal?: AbortSignal,
): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    if (!isOpen()) return reject(offline());
    if (signal?.aborted) return reject(new KodaError('rpc.cancelled'));
    const done = (error: Error | undefined, stream: ClientChannel) => {
      // 1 is "administratively prohibited": the server does not forward at all.
      const denied = (error as { reason?: unknown } | undefined)?.reason === 1;
      if (error)
        return reject(
          isOpen()
            ? new KodaError(denied ? 'host.forwarding_denied' : 'host.unreachable')
            : offline(),
        );
      stream.on('error', () => undefined);
      if (signal?.aborted) {
        stream.destroy();
        return reject(new KodaError('rpc.cancelled'));
      }
      resolve(stream);
    };
    if ('socketPath' in to) client.openssh_forwardOutStreamLocal(to.socketPath, done);
    else client.forwardOut(LOOPBACK, 0, to.host, to.port, done);
  });
}
