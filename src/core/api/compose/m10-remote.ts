import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import type { Activity } from '@koda/contracts/host-bridge';
import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import { SETTINGS_REGISTRY } from '@koda/contracts/settings';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import type { KillSwitchService } from '../../guardrails';
import type { HostRoom } from '../../host-side/room';
import type { ProcessesModule } from '../../processes';
import {
  SETTING_KEYS,
  createRemote,
  createTailnet,
  remoteApi,
  type CallApprovals,
  type RoomBridge,
  type CardDeps,
  type DeviceParticipant,
  type PushTransport,
  type RemoteRpc,
  type RemoteSecrets,
  type RemoteSettings,
  type RemoteValues,
} from '../../remote';
import type { Secrets } from '../../secrets';
import type { SettingsService } from '../../settings';
import type { WipeOutcome } from '../../storage';
import type { Core } from '../compose';
import { createWsServer } from '../ws';
import { late } from './late';
import { buildRelay } from './m10-relay';
import { readShell, shellFolder } from './m10-shell';
import type { Kernel } from './types';

/** Remote access (L24) over the rest of the Core: its keys, its settings and the API behind it. */

const OWNER = 'remote';

/** The keys of remote access in the vault, each under its own owner id (L24 §2.5). */
function remoteSecrets(k: Kernel, secrets: Secrets): RemoteSecrets {
  const row = k.db.conn
    .prepare<[string, string], string>(
      'select id from secrets where owner_kind = ? and owner_id = ? order by id limit 1',
    )
    .pluck();
  return {
    unlocked: () => secrets.vault.state() === 'unlocked',
    onUnlocked: (listener) => secrets.vault.onUnlocked(listener),
    read(name) {
      const id = row.get(OWNER, name);
      return id === undefined ? undefined : secrets.store.resolve(`secret://${id}`);
    },
    async write(name, value) {
      const id = row.get(OWNER, name);
      await secrets.api.setSecret(
        {
          ...(id === undefined ? {} : { id }),
          kind: 'generic',
          label: name,
          value,
          ownerKind: OWNER,
          ownerId: name,
        },
        'system',
      );
    },
  };
}

function remoteSettings(k: Kernel, settings: SettingsService): RemoteSettings {
  const names = Object.keys(SETTING_KEYS) as (keyof RemoteValues)[];
  return {
    read() {
      const entries = names.map((name) => {
        const { schema, default: spec } = SETTINGS_REGISTRY[SETTING_KEYS[name]];
        const stored = schema.safeParse(k.settings.get(SETTING_KEYS[name]));
        return [name, stored.success ? stored.data : 'value' in spec ? spec.value : undefined];
      });
      return Object.fromEntries(entries) as RemoteValues;
    },
    async write(change, by) {
      const entries = Object.entries(change).map(([name, value]) => [
        SETTING_KEYS[name as keyof RemoteValues],
        value,
      ]);
      await settings.setTogether(Object.fromEntries(entries) as Record<string, unknown>, by);
    },
  };
}

export function buildRemote(
  k: Kernel,
  deps: {
    secrets: Secrets;
    settings: SettingsService;
    processes: Pick<ProcessesModule, 'probe'>;
    buildId: string;
    participants: readonly DeviceParticipant[];
    /** On a host: its own room, and no other place (L24b §5.18.1). */
    room?: Pick<HostRoom, 'settings' | 'secrets'> | undefined;
    /** On a desktop: the rooms of its hosts. */
    rooms?: RoomBridge | undefined;
    /** The questions of L09 about the calls of devices. */
    calls: { approvals: CallApprovals; approvalMs(): number };
    card: CardDeps;
    pushTransport: PushTransport;
    killSwitch: Pick<KillSwitchService, 'subscribe'>;
  },
) {
  const { secrets } = deps;
  const api = late<RemoteRpc>('remote API');
  const keys = deps.room?.secrets ?? remoteSecrets(k, secrets);
  const { relayConnect, ...overrides } = k.overrides.remote ?? {};
  const relay = buildRelay(k, () => remote.room(), relayConnect);
  const wasSetUp = k.db.conn
    .prepare('select exists (select 1 from secrets where owner_kind = ?)')
    .pluck();
  const remote: ReturnType<typeof createRemote> = createRemote({
    ...k,
    logger: k.logger.child({ module: 'remote' }),
    random: (size) => new Uint8Array(randomBytes(size)),
    secrets: keys,
    settings: deps.room?.settings ?? remoteSettings(k, deps.settings),
    hostname,
    // The files of the phone's app come with its build (L30 §5.12).
    shell: readShell(shellFolder(k.ports.resourcesDir)),
    tailnet: createTailnet({
      runner: deps.processes.probe,
      platform: k.ports.runtime.platform as NodeJS.Platform,
    }),
    rpc: { attach: (socket, client) => api.get().attach(socket, client) },
    hello: { coreBuildId: deps.buildId, contractVersion: CONTRACT_VERSION },
    participants: deps.participants,
    ...deps.calls,
    card: deps.card,
    pushTransport: deps.pushTransport,
    relay: relay.front,
    ...overrides,
  });

  let stopped = k.config.safeMode;
  const quietly = (work: Promise<unknown>) =>
    void work.catch((error: unknown) => k.logger.warn('remote access did not follow', { error }));
  const watched = new Set<string>(Object.values(SETTING_KEYS));
  const offs: (() => void)[] = [];
  function start(): void {
    deps.calls.approvals.withdrawAll();
    if (stopped) return;
    offs.push(
      deps.killSwitch.subscribe((engaged) => {
        if (engaged) remote.trust.killed();
      }),
      keys.onUnlocked(() => quietly(remote.retry())),
      k.bus.on('settings.changed', (change) => {
        const { key } = change as { key?: unknown };
        if (typeof key === 'string' && watched.has(key)) quietly(remote.followSettings());
      }),
      k.bus.on('network.changed', ({ online }) => {
        if (online) quietly(remote.networkChanged());
      }),
      k.bus.on('power.resumed', remote.resumed),
    );
    quietly(
      secrets.vault.ready().then(async () => {
        if (!stopped) await remote.start();
      }),
    );
  }
  function unwatch(): void {
    stopped = true;
    for (const off of offs.splice(0)) off();
  }

  return {
    remote,
    /** Webhooks that come over the relay. */
    relay: { base: relay.base, take: relay.take },
    service: remoteApi(remote, { ...k, rooms: deps.rooms }),
    start,
    /** The sockets are gone when it resolves. */
    async stop() {
      unwatch();
      relay.stop();
      await remote.shutdown();
    },
    /** The database closes next, so nothing is written after this returns. */
    close() {
      unwatch();
      relay.stop();
      remote.abandon();
    },
    /** Channels talk to the API once there is one. */
    connect: (core: Core) => api.set(createWsServer(core, 'remote')),
    /** L22 §3.1: absent until somebody set remote access up. */
    snapshot(): StatusSnapshotEntity['remote'] {
      const { enabled, state } = remote.status();
      if (!enabled && wasSetUp.get(OWNER) !== 1) return undefined;
      return { enabled, state, devicesConnected: remote.connections.connectedDevices() };
    },
    /** L01 §5.5, L24 §5.11: the app stays open, and awake when the user wants that. */
    activity(of: Activity): Activity {
      const { state, keepAwake } = remote.status();
      if (state !== 'listening') return of;
      return { ...of, remoteListening: true, keepAwake: of.keepAwake || keepAwake };
    },
    revokeAll(): Promise<WipeOutcome> {
      remote.devices.revokeAll();
      return Promise.resolve([{ step: 'devices', target: 'remote-devices', ok: true }]);
    },
  };
}
export type RemoteAccess = ReturnType<typeof buildRemote>;
