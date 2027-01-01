import { KodaError, isKodaError } from '../../kernel';
import { localWayName } from '../../link';
import { q } from '../install/shell';
import type { HostDriver, HostLink } from '../ports';
import { toLocalPort } from '../ssh/local-port';

/**
 * Leads the Core of a host to one model server of this computer (L24b §5.15). It is a socket in the
 * folder of that Core, so no other user of the host gets to it. Where the SSH server forwards no
 * sockets it is a port, and the host finds its number in a file. A Windows host always has a port.
 */
export interface LocalWay {
  close(): Promise<void>;
}

export type WayHost = Pick<HostDriver, 'home' | 'namespace' | 'script' | 'os' | 'files'>;

const SCRIPT_MS = 30_000;
const PATH_BYTES = 104;

function serverOf(origin: string): { host: string; port: number } {
  const { hostname, port, protocol } = new URL(origin);
  return {
    host: hostname.replace(/^\[(.*)\]$/, '$1'),
    port: Number(port) || (protocol === 'https:' ? 443 : 80),
  };
}

/** The file with the number of the port, and what an earlier way left. */
interface Notes {
  clear(signal: AbortSignal): Promise<void>;
  tell(port: number, signal: AbortSignal): Promise<void>;
}

function posixNotes(host: WayHost, at: string): Notes {
  const run = async (text: string, signal: AbortSignal) => {
    const { code } = await host.script(text, { timeoutMs: SCRIPT_MS, signal });
    if (code !== 0) throw unreachable();
  };
  const file = q(`${at}.port`);
  return {
    clear: (signal) => run(`rm -f -- ${q(`${at}.sock`)} ${file}\n`, signal),
    tell: (port, signal) =>
      run(
        `umask 077; printf '%s\\n' ${String(port)} > ${file}.new && mv -f -- ${file}.new ${file}\n`,
        signal,
      ),
  };
}

/** The folder of the Core belongs to its user alone, and a file in it has the same rights. */
function windowsNotes({ files }: WayHost, at: string): Notes {
  const file = `${at}.port`;
  const drop = async (path: string) => {
    if (await files.lstat(path)) await files.remove(path);
  };
  return {
    clear: () => drop(file),
    async tell(port) {
      await drop(`${file}.new`);
      await files.create(`${file}.new`, Buffer.from(`${String(port)}\n`), 0o600);
      await files.replace(`${file}.new`, file);
    },
  };
}

const unreachable = () => new KodaError('host.unreachable', { detail: 'the folder of its Core' });

export async function openLocalWay(
  link: Pick<HostLink, 'listen'>,
  host: WayHost,
  origin: string,
  signal: AbortSignal,
): Promise<LocalWay> {
  const windows = host.os === 'windows';
  const parts = [host.home, '.koda', 'n', host.namespace, 'run', localWayName(origin)];
  const at = parts.join(windows ? '\\' : '/');
  const socketPath = `${at}.sock`;
  const server = serverOf(origin);
  const accept: Parameters<HostLink['listen']>[1] = (stream) =>
    toLocalPort(server.port, stream, server.host);
  const notes = windows ? windowsNotes(host, at) : posixNotes(host, at);
  // A link that broke leaves its socket behind, and nobody can listen there again.
  await notes.clear(signal);

  async function onSocket() {
    // Node knows no socket with a path there (R5070).
    if (windows || Buffer.byteLength(socketPath) >= PATH_BYTES) return undefined;
    try {
      return await link.listen({ socketPath }, accept);
    } catch (error) {
      if (isKodaError(error) && error.code === 'host.forwarding_denied') return undefined;
      throw error;
    }
  }
  async function onPort() {
    const listener = await link.listen({ port: 0 }, accept);
    if (listener.port === null) throw unreachable();
    await notes.tell(listener.port, signal);
    return listener;
  }
  const listener = (await onSocket()) ?? (await onPort());
  return {
    async close() {
      await listener.close().catch(() => undefined);
      // The host may be away. The next way with this name begins with the same.
      await notes.clear(new AbortController().signal).catch(() => undefined);
    },
  };
}
