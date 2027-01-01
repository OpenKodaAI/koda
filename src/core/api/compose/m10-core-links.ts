import { createHash, randomBytes } from 'node:crypto';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import {
  type BootAccess,
  createCoreLinks,
  createSyncRows,
  greet,
  type CoreUpdates,
  type HostDriver,
  type HomeServices,
  type HostLink,
  type HostRow,
  type HostRows,
  type InstallHost,
} from '../../hosts';
import { KodaError, type KodaErrorCode } from '../../kernel';
import { compatibilityOf } from '../../link';
import type { Secrets } from '../../secrets';
import type { HostUse } from './m10-host-use';
import { servesWork } from './m10-host-use';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** The links with the Cores that Koda runs on hosts (L24b §4.4, §5.12 to §5.14). */

/** What both sides know and neither sends: the hash of the token (L24b §5.13). */
const linkKeyOf = (token: string): Uint8Array =>
  createHash('sha256').update(token, 'utf8').digest();

/** Only a Core that is there. While its version changes, nobody looks for it. */
const hasCore = (row: HostRow | undefined): row is HostRow =>
  servesWork(row) &&
  row?.mode === 'remote-core' &&
  row.core_version !== null &&
  !row.cleanup_pending;

/** Nobody listens there, or the SSH server does not lead there. */
const NOT_THERE = new Set<string | undefined>(['host.unreachable', 'host.forwarding_denied']);

const socketOf = ({ home, namespace }: HostDriver) => ({
  socketPath: `${home}/.koda/n/${namespace}/run/core.sock`,
});

/** The installer works on a platform that it has a build for. */
function installable({ target, namespace, path, script, upload }: HostDriver): InstallHost {
  if (target === null) throw new KodaError('host.unsupported_platform');
  return { target, namespace, path, script, upload };
}

export function buildCoreLinks(
  k: Kernel,
  deps: {
    use: HostUse;
    links: Parameters<typeof createCoreLinks>[0]['links'];
    rows: HostRows;
    secrets: Pick<Secrets, 'store' | 'vault'>;
    /** What follows from the version of a Core that answers (L24b §5.22). */
    updates(): Pick<CoreUpdates, 'met' | 'changing'>;
  },
) {
  const { use, links, rows, secrets, updates } = deps;
  const { find } = rows;
  const logger = k.logger.child({ module: 'core-link' });
  const sync = createSyncRows(k.db);
  /** The first probe says whether the host forwards sockets. Until then one is tried. */
  const sockets = (hostId: string, { os }: HostDriver) =>
    // A Core on Windows has a port and nothing else (R5070).
    os !== 'windows' && find(hostId)?.capabilities?.forwards.streamLocal !== false;
  const homes: ((hostId: string) => HomeServices)[] = [];

  const open = async (ssh: HostLink, signal: AbortSignal): Promise<InstallHost> =>
    installable(await use.drivers.on(ssh, signal));

  const connected = (hostId: string): HostLink => {
    const link = links.current(hostId);
    if (!link) throw new KodaError('host.offline');
    return link;
  };

  /** Starts one version of the Core, and returns when this desktop reaches it. */
  async function startCore(ssh: HostLink, version: string, signal: AbortSignal): Promise<void> {
    const driver = await use.drivers.on(ssh, signal);
    const host = installable(driver);
    const other = version !== k.opened.appVersion;
    const start = (loopback: boolean) =>
      use.installer.startCore(host, version, { signal, loopback, other, path: driver.path });
    if (!sockets(ssh.hostId, driver)) return start(true);
    await start(false);
    // It listens now. An SSH server that forwards no sockets says the same as for one that nobody
    // listens on, so this is the first moment that tells them apart.
    try {
      (await ssh.dial(socketOf(driver), signal)).destroy();
    } catch (error) {
      if (!NOT_THERE.has(codeOf(error))) throw error;
      // It has a port already when the name of the socket is too long there (R4874, R5240).
      if ((await use.installer.corePort(host, signal)) !== undefined) return;
      await use.installer.stopCore(host, signal);
      await start(true);
    }
  }

  const service = createCoreLinks({
    ...{ clock: k.clock, logger, links },
    random: () => randomBytes(4).readUInt32LE() / 2 ** 32,
    meta: {
      contractMajor: compatibilityOf(CONTRACT_VERSION),
      schemaVersion: k.opened.schemaHead ?? '',
    },
    hasCore: (hostId) => hasCore(find(hostId)) && !updates().changing(hostId),
    key(hostId) {
      const secret = find(hostId)?.core_link_token_secret;
      return secret ? linkKeyOf(secrets.store.resolve(`secret://${secret}`)) : undefined;
    },
    async dial(ssh, signal) {
      const driver = await use.drivers.on(ssh, signal);
      if (sockets(ssh.hostId, driver)) {
        try {
          return await ssh.dial(socketOf(driver), signal);
        } catch (error) {
          if (!NOT_THERE.has(codeOf(error))) throw error;
        }
      }
      const port = await use.installer.corePort(installable(driver), signal);
      if (port === undefined) throw new KodaError('host.unreachable');
      return ssh.dial({ host: '127.0.0.1', port }, signal);
    },
    async start(ssh, signal) {
      const row = find(ssh.hostId);
      if (row?.mode !== 'remote-core' || row.core_version === null)
        throw new KodaError('host.core_down');
      try {
        await startCore(ssh, row.core_version, signal);
      } catch (error) {
        // Its database is one of a later version, which the host still knows (L24b §5.22).
        if (codeOf(error) !== 'host.core_newer') throw error;
        const { current } = await use.installer.recorded(await open(ssh, signal), signal);
        if (current === undefined || current === row.core_version) throw error;
        await startCore(ssh, current, signal);
      }
    },
    home: (hostId) => Object.assign({}, ...homes.map((part) => part(hostId))) as HomeServices,
    hello: (session, renewed) =>
      greet(
        {
          ...{ db: k.db, clock: k.clock, sync },
          desktopVersion: k.opened.appVersion,
          settings: () => ({
            maxOfflineHours: settingOf(k, 'hosts.maxOfflineHours'),
            idleExitHours: settingOf(k, 'hosts.coreIdleExitHours'),
            closedSessionDays: settingOf(k, 'hosts.sessionRetentionDays'),
          }),
        },
        session,
        renewed,
      ),
    onMet(session, coreVersion, meeting) {
      const { hostId, contractVersion } = session;
      if (coreVersion !== k.opened.appVersion || meeting !== 'fits')
        logger.info('the Core of a host has another version', {
          ...{ hostId, coreVersion, contractVersion, meeting },
        });
      updates().met(session, coreVersion, meeting);
    },
    onRefused: (hostId) =>
      void k.db.write((tx) =>
        k.events.append(tx, {
          name: 'host.link_auth_failed',
          principal: 'system',
          audit: true,
          payload: { hostId, side: 'host' },
          entityKind: 'host',
          entityId: hostId,
        }),
      ),
  });
  k.bus.on('core.stopping', secrets.vault.onUnlocked(service.nudge));
  return {
    ...service,
    sync,
    /** The host as the installer sees it. */
    open,
    startCore,
    /** The service that starts the Core with its host (§5.33.5). It needs a connection. */
    boot: {
      async place(hostId) {
        const link = links.current(hostId);
        if (!link) return undefined;
        const driver = await use.drivers.on(link);
        const { os, home, namespace, path } = driver;
        return { ...{ os, home, namespace, path }, loopback: !sockets(hostId, driver) };
      },
      install: async (hostId, place, signal) =>
        use.installer.installBoot(await open(connected(hostId), signal), place, signal),
      remove: async (hostId, signal) =>
        use.installer.removeBoot(await open(connected(hostId), signal), signal),
    } satisfies BootAccess,
    /** A new token for the link. Gives what `data/link.key` of the host has to hold. */
    issueKey(hostId: string): Uint8Array {
      const row = rows.find(hostId);
      if (!row) throw new KodaError('host.not_found');
      const token = randomBytes(32).toString('base64url');
      const known = { id: row.id, name: row.name, token: row.core_link_token_secret };
      const ref = secrets.store.setLinkToken(known, token);
      k.db.write((tx) =>
        rows.update(tx, hostId, { core_link_token_secret: ref.slice('secret://'.length) }),
      );
      return linkKeyOf(token);
    },
    /** What a host may ask of this desktop (`home.*`), from the area that owns each part. */
    serveHome: (part: (hostId: string) => HomeServices) => void homes.push(part),
  };
}
export type CoreLinksArea = ReturnType<typeof buildCoreLinks>;

const codeOf = (error: unknown): KodaErrorCode | undefined =>
  error instanceof KodaError ? error.code : undefined;
