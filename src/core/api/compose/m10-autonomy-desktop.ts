import type { HostServices } from '@koda/contracts/rpc/connection-service';
import { ProviderBrandSchema } from '@koda/contracts/entities/provider';
import { BRANDS } from '@koda/contracts/providers/brands';
import type { IntegrationGrants } from '../../agents';
import {
  createAutonomy,
  createDesktopVault,
  type HostGrant,
  type HostInstalls,
  type VaultKind,
} from '../../hosts';
import type { IntegrationHostLink, IntegrationHostManager } from '../../integrations';
import { isKodaError } from '../../kernel';
import { providerNetOf, type NetPeer } from '../../providers';
import type { Secrets } from '../../secrets';
import type { CoveredSigning } from './covered';
import { keyPageOf } from './m10-cleanup';
import { policySnapshots } from './m10-autonomy-policy';
import { keepHosts } from './m10-host-keep';
import { hostBudgets } from './m10-host-budgets';
import type { HostLinks } from './m10-hosts';
import type { RemoteAccess } from './m10-remote';
import { desktopRooms } from './m10-room';
import type { M3Area } from './m3';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** "Run on its own" over the rest of the desktop (L24b §5.33). A host has the other half. */

const grantOf = (row: ReturnType<IntegrationHostManager['ofHost']>[number]): HostGrant => ({
  ...{ grantId: row.id, hostId: row.hostId, vendor: row.integrationId, kind: row.kind },
  ...{ accountLabel: row.accountLabel, manualUrl: row.revokeUrl },
  status: row.status === 'revoked' ? 'revoke_owed' : row.status,
  revocable: row.revocation === 'endpoint' ? 'endpoint' : 'manual',
});

export function desktopAutonomy(
  k: Kernel,
  deps: {
    m3: M3Area;
    signing: CoveredSigning;
    secrets: Secrets;
    links: HostLinks;
    net: NetPeer;
    grants: Pick<IntegrationHostManager, 'reconnect' | 'revokeHost' | 'ofHost'>;
    /** What each agent may use. */
    grantsOf: Pick<IntegrationGrants, 'list'>;
    remote(): RemoteAccess;
    installs: HostInstalls;
  },
) {
  const { m3, signing, secrets, links, grants } = deps;
  const { rows, cores } = links;
  const { store } = secrets;
  const { budgets } = m3.safety;
  const net = providerNetOf(deps.net);
  const logger = k.logger.child({ module: 'host-autonomy' });
  const provider = k.db.conn.prepare(
    `select c.connection_id as connectionId, p.brand, p.base_url as baseUrl
       from provider_credentials c join provider_connections p on p.id = c.connection_id
      where c.secret_id = ?`,
  );
  const connectionOf = (ref: string) =>
    provider.get(ref.replace('secret://', '')) as
      { connectionId: string; brand: string; baseUrl: string | null } | undefined;

  /** Where the key may be sent, so one that is bound to another place does not leave (L03 §5.4). */
  function originOf(ref: string): string | undefined {
    const row = connectionOf(ref);
    if (!row) return undefined;
    const brand = ProviderBrandSchema.parse(row.brand);
    const baseUrl = row.baseUrl ?? BRANDS[brand].defaultBaseUrl;
    if (baseUrl === null) return undefined;
    return net.keyOrigin({
      ...{ connectionId: row.connectionId, brand, baseUrl },
      ...{ credentialId: null, secret: null, credentialKind: 'api-key' },
    });
  }

  const vault = createDesktopVault({
    ...{ db: k.db, clock: k.clock, logger, cores },
    isOn: (hostId) => rows.find(hostId)?.autonomy === 'on',
    valueOf({ ref, kind }: { ref: string; kind: VaultKind }) {
      if (!ref.startsWith('secret://')) return undefined;
      try {
        const targetOrigin = kind === 'provider' ? originOf(ref) : undefined;
        // A provider key without a known place goes nowhere.
        if (kind === 'provider' && targetOrigin === undefined) return undefined;
        return store.resolve(ref as `secret://${string}`, targetOrigin ? { targetOrigin } : {});
      } catch (error) {
        if (!isKodaError(error)) throw error;
        return undefined;
      }
    },
    integrations: () => grants,
  });

  /** What cannot be reached now is tried again while it is awaited. */
  const meet = (hostId: string) => {
    if (!k.config.safeMode) links.links.need(hostId).catch(() => undefined);
  };
  const rooms = desktopRooms(k, { links, remote: deps.remote });
  const module = createAutonomy({
    ...{ db: k.db, clock: k.clock, feed: k.feed, events: k.events, domainBus: k.domainBus },
    ...{ logger, rows, cores, vault },
    installs: deps.installs,
    policy: policySnapshots(k, { m3, signing, grantsOf: deps.grantsOf }),
    webhookPort: () => settingOf(k, 'automations.webhookPort'),
    budgets: hostBudgets(k, budgets),
    grants: { of: (hostId) => grants.ofHost(hostId).map(grantOf), revoke: grants.revokeHost },
    vendorOf(ref) {
      const brand = connectionOf(ref)?.brand;
      return brand === undefined ? undefined : keyPageOf(brand);
    },
    room: rooms.room,
    boot: links.boot,
    giveUp(tx, { id }) {
      store.deleteOwned(tx, 'host', id, 'local-desktop');
      rows.update(tx, id, { core_state: 'none', core_version: null });
      links.left(tx, id, 'host_removed');
    },
    dropLink: links.abandoned,
    cleanupError: links.cleanupError,
    astray: (hostId) =>
      rows.find(hostId)?.archived_at === null &&
      links.links.status(hostId).error === 'host.place_changed',
    reachable: (hostId) =>
      rows.find(hostId)?.archived_at === null && links.links.status(hostId).state === 'online',
    meet,
    killEngaged: m3.procs.killEngaged,
    ownSwitch: (hostId) => links.ownSwitch.isSet() && links.ownSwitch.get().of(hostId),
  });
  const keep = keepHosts(k, links, module.awaited);
  links.autonomy.set(module);
  for (const step of module.steps) cores.step(step);
  cores.onNewDataDirectory(module.lost);
  links.onLeft((tx, hostId, reason) => module.left(tx, hostId, reason));

  /**
   * What the host holds of the person's choices is about these, and an install is made of them. The
   * topic of the hosts is not one: what is written down about an install is in it.
   */
  const TOPICS = new Set([
    ...['guardrails', 'agents', 'settings', 'profile', 'memory', 'skills', 'knowledge'],
    ...['providers', 'integrations', 'mcp', 'tools'],
  ]);
  const isInstalled = k.db.conn
    .prepare("select 1 from host_installs where automation_id = ? and desired <> 'removed'")
    .pluck();
  let seen = k.feed.head();
  const offs = [
    k.bus.on('feed.appended', ({ head }) => {
      const read = k.feed.read(seen);
      seen = head;
      if (
        read.type === 'resync' ||
        read.items.some(
          ({ topic, entityId }) =>
            TOPICS.has(topic) || (topic === 'automations' && isInstalled.get(entityId) === 1),
        )
      )
        module.changed();
    }),
    secrets.vault.onUnlocked(() => {
      module.changed();
      for (const { id } of rows.all()) vault.push(id);
    }),
  ];
  k.bus.on('core.stopping', () => {
    for (const off of offs.splice(0)) off();
    module.stop();
  });

  return {
    ...{ vault, module, rooms },
    /** A host that worked alone since the last start is asked what it did. */
    start(): void {
      keep.look();
      for (const id of keep.held()) meet(id);
    },
    /** `hosts.*` with what is about autonomy. */
    services(given: HostServices): HostServices {
      const { hosts } = given;
      if (!hosts) return given;
      const { services } = module;
      const { update } = hosts;
      return {
        ...given,
        hosts: {
          ...hosts,
          async setAutonomy(input, caller) {
            await services.set(input, caller);
            const value = await links.detail(input.id, caller.clientId);
            return { value, changeSeq: k.feed.head() };
          },
          ...(update && {
            async update(...input: Parameters<typeof update>) {
              const answer = await update(...input);
              // The environment of a host is in every install there.
              module.changed();
              return answer;
            },
          }),
          async autonomyStatus({ id }, { principal }) {
            const status = services.status(id);
            const boot = principal === 'local-desktop' ? await services.boot(id) : undefined;
            return boot ? { ...status, boot } : status;
          },
          owed: ({ id }) => services.owed(id),
          async abandon({ id }, caller) {
            const value = await services.abandon(id, caller);
            return { value, changeSeq: k.feed.head() };
          },
        },
      };
    },
  };
}
export type DesktopAutonomy = ReturnType<typeof desktopAutonomy>;

/** The integrations are built before the links, so they ask through this. */
export function lateHostLink(built: () => DesktopAutonomy | undefined): IntegrationHostLink {
  return {
    inspect: (hostId, refs) => built()?.vault.link.inspect(hostId, refs),
    send: (hostId, payload, signal) =>
      built()?.vault.link.send(hostId, payload, signal) ?? Promise.resolve({ ok: false }),
    queueDelete: (tx, hostId, grantId) => built()?.vault.link.queueDelete(tx, hostId, grantId),
    rescoped: (hostId, grantId, scope) =>
      built()?.vault.link.rescoped?.(hostId, grantId, scope) ?? false,
    uses: (...asked) => built()?.vault.link.uses?.(...asked) ?? false,
  };
}
