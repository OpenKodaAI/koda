import { createHash, randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { hostServesContract, type LinkMeta } from '@koda/contracts/link';
import { KodaError, type Clock, type Logger } from '../../kernel';
import {
  challengeDesktop,
  linkRouter,
  openChannel,
  serveLink,
  WIRE_BYTES,
  wireOf,
  type LinkServices,
} from '../../link';
import type { HostConnections, HostLink, LinkStatus } from '../ports';
import type { CoreLinkDeps } from './core-link';
import { createCoreLinks } from './service';

/** A desktop with one host whose SSH connection the test cuts and restores. */

export const HOST = 'hst_0000000000000000000000HST1';
export const NAMESPACE = '01J0000000000000000000HOST';
export const KEY = createHash('sha256').update('the token of this pair').digest();
export const META: LinkMeta = { contractMajor: 11, schemaVersion: '20261231000400_host_side' };

export function sshOf(where: { port: number | undefined }) {
  const listeners = new Set<Parameters<HostConnections['onStatus']>[0]>();
  let up: { link: HostLink; end(): void; streams: Set<Duplex> } | undefined;
  const status = (state: LinkStatus['state']): LinkStatus => ({ state, error: null, via: null });
  const tell = (now: LinkStatus['state'], before: LinkStatus['state']) => {
    for (const listener of listeners) listener(HOST, status(now), status(before));
  };
  return {
    links: {
      current: () => up?.link,
      onStatus(listener: Parameters<HostConnections['onStatus']>[0]) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as Pick<HostConnections, 'current' | 'onStatus'>,
    online() {
      let end = () => {};
      const lost = new Promise<void>((resolve) => {
        end = resolve;
      });
      const link = { hostId: HOST, namespace: NAMESPACE, lost } as unknown as HostLink;
      up = { link, end, streams: new Set() };
      tell('online', 'connecting');
    },
    /** `silent`: the host hears nothing of it, as when a network goes away. */
    offline({ silent = false } = {}) {
      const before = up;
      up = undefined;
      if (!silent) for (const stream of before?.streams ?? []) stream.destroy();
      before?.end();
      tell('backoff', 'online');
    },
    dial(_link: HostLink, signal: AbortSignal): Promise<Duplex> {
      return new Promise((resolve, reject) => {
        if (where.port === undefined) return reject(new KodaError('host.unreachable'));
        const socket = connect(where.port, '127.0.0.1');
        socket.once('connect', () => resolve(socket));
        socket.once('error', () => reject(new KodaError('host.unreachable')));
        signal.addEventListener('abort', () => reject(new KodaError('host.offline')));
        up?.streams.add(socket);
      });
    },
  };
}

export type DesktopEnd = ReturnType<typeof desktopEnd>;
export function desktopEnd(
  clock: Clock,
  logger: Logger,
  where: { port: number | undefined },
  patch: Partial<CoreLinkDeps> = {},
) {
  const ssh = sshOf(where);
  const seen: string[] = [];
  const service = createCoreLinks({
    clock,
    logger,
    random: () => 0.5,
    meta: META,
    links: ssh.links,
    hasCore: () => true,
    key: () => KEY,
    dial: ssh.dial,
    start: () => Promise.reject(new KodaError('host.install_failed')),
    home: () => ({}),
    onMet(_session, _version, meeting) {
      if (meeting !== 'fits') seen.push(`frozen ${meeting}`);
    },
    onRefused: () => void seen.push('refused'),
    ...patch,
    hello: ({ call }) =>
      call.hostlink.hello({
        contractVersion: '0.11.0',
        desktopVersion: '1.0.0',
        maxOfflineMs: 86_400_000,
        idleExitMs: 86_400_000,
        closedSessionRetentionMs: 0,
      }),
  });
  service.onStatus((_, { state }) => void seen.push(state));
  service.start();
  return { service, ssh, seen, state: () => service.status(HOST).state };
}

/** The Core of a host as far as the link needs one. The real one is in the composed tests. */
export async function fakeCore(
  clock: Clock,
  logger: Logger,
  given: { meta?: LinkMeta; key?: Uint8Array; contractVersion?: string; closeWith?: number } = {},
) {
  const said: string[] = [];
  const services: LinkServices<typeof hostServesContract> = {
    system: {
      v1: {
        version: () => {
          said.push('version');
          return {
            ...{ coreVersion: '1.0.0', contractVersion: given.contractVersion ?? '0.11.0' },
            ...{ buildId: 'b', platform: 'linux', arch: 'x64' },
          };
        },
      },
    },
    hostlink: {
      hello: () => {
        said.push('hello');
        return {
          ...{ changeSeqHead: 7, schemaVersion: META.schemaVersion, dataDirId: 'data-dir-1' },
          ...{ killSwitch: false, offlinePausedRunIds: [], vault: 'none', quiesced: false },
        };
      },
      killSwitch: ({ engaged }) => {
        said.push(`killSwitch ${String(engaged)}`);
        return { ok: true, pausedRunIds: [] };
      },
    },
  };
  const http = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: WIRE_BYTES });
  await new Promise((resolve) => http.once('listening', resolve));
  const sockets: WebSocket[] = [];
  http.on('connection', (ws) => {
    sockets.push(ws);
    void (async () => {
      const wire = wireOf(ws, clock);
      const { key = KEY, meta = META } = given;
      const side = { clock, key, namespace: NAMESPACE, meta };
      const checked = await challengeDesktop(wire, { ...side, random: (n) => randomBytes(n) });
      if (!checked.ok) return void said.push(`refused ${checked.end}`);
      if (given.closeWith) return wire.close(given.closeWith);
      serveLink(
        openChannel(wire, clock),
        linkRouter(hostServesContract, services, 'rpc.not_found'),
        {
          clock,
          logger,
        },
      );
    })();
  });
  return {
    port: (http.address() as { port: number }).port,
    said,
    sockets,
    given,
    cut: () => void sockets.at(-1)?.terminate(),
    close() {
      for (const ws of sockets) ws.terminate();
      http.close();
    },
  };
}
