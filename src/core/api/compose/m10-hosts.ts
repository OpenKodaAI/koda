import { randomBytes } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import type { WriteTx } from '../../db';
import {
  createAttempts,
  createConnections,
  createCoreUpdates,
  createHostRegistry,
  createHostJobs,
  createHostRows,
  createHostRuntimes,
  createLinkRecords,
  createPlaceCheck,
  owedView,
  probeHost,
  placeOverLink,
  systemDialer,
  type AutonomyModule,
  type CoreUpdates,
  type HostLink,
  type HostRunsModule,
  type LeaveReason,
} from '../../hosts';
import type { CoveredSigning } from './covered';
import { late } from './late';
import { buildCoreLinks } from './m10-core-links';
import { buildHostUse, servesWork, type HostUseDeps } from './m10-host-use';
import { createSameHome } from './m10-host-place';
import { hostRuntimePin, offeredRuntimes } from './m10-host-runtimes';
import { hostWorkOf } from './m10-host-work';
import { systemSsh } from './m10-system-ssh';
import { foldersOf } from './m10-project-trust';
import { KodaError } from '../../kernel';
import { inheritedEnvironment, type Secrets } from '../../secrets';
import type { Kernel } from './types';

/** The hosts of the user and their links over the rest of the Core (L24b §4). */

const LOST_WITH_HOST = [
  { table: 'unsandboxed_targets', key: 'target_key' },
  { table: 'runtime_full_access_acks', key: 'id' },
] as const;

export function buildHostLinks(
  k: Kernel,
  deps: HostUseDeps & {
    secrets: Secrets;
    signing: Pick<CoveredSigning, 'remove'>;
    /** Ends the MCP servers and the terminals on a host. Its folder is about to go (§5.23). */
    endOn(hostId: string): Promise<void>;
  },
) {
  const { secrets, signing } = deps;
  const { osUser, runtime } = k.ports;
  const home = osUser.homeDir ?? homedir();
  const platform = runtime.platform as NodeJS.Platform;
  const random = (size: number) => new Uint8Array(randomBytes(size));
  const logger = k.logger.child({ module: 'hosts' });
  const rows = createHostRows({ ...k, random });
  const records = createLinkRecords({ ...k, rows });
  const agent = process.env['SSH_AUTH_SOCK'];
  const childEnv = () => ({
    ...inheritedEnvironment({ source: process.env, platform, redactor: secrets.redactor }),
    ...(agent ? { SSH_AUTH_SOCK: agent } : {}),
  });
  const { system, close: closeSystem } = systemSsh(k, platform, childEnv);
  const attempts = createAttempts({
    clock: k.clock,
    home,
    localUser: osUser.username ?? '',
    // Only to read `${NAME}` in the user's own file and to find the agent. A child gets the list.
    env: () => process.env,
    platform,
    dialer: systemDialer,
    proxy: { spawner: deps.procs.processes.spawner, env: childEnv, cwd: home, platform },
    secret: secrets.store.resolve,
    ...(system ? { system } : {}),
  });
  const links = createConnections({
    ...{ clock: k.clock, logger },
    random: () => randomBytes(4).readUInt32LE() / 2 ** 32,
    attempts,
    records,
    async prepare(link, signal) {
      // Another machine than the one that has the Koda of this desktop is asked for nothing.
      await place.check(link, signal);
      // What an earlier use still owes the host goes first.
      await registry.prepare(link, signal);
      await use.drivers.prepare(link, signal);
      await sameHome(link);
    },
  });
  const use = buildHostUse(k, links, rows.find, deps);
  const sameHome = createSameHome(k, { rows, opened: use.drivers.opened });

  /** The acknowledgements that count for this host only (R72). */
  function kept(conn: WriteTx['conn'], hostId: string) {
    const trusts = foldersOf(conn, hostId).map((key) => ({ table: 'trusted_folders', key }));
    const others = LOST_WITH_HOST.flatMap(({ table, key }) =>
      (
        conn
          .prepare(`select ${key} from ${table} where target_key = ? order by ${key}`)
          .pluck()
          .all(hostId) as string[]
      ).map((row) => ({ table, key: row })),
    );
    return [...others, ...trusts];
  }

  /** These first, because they would start again when only their programs ended. */
  async function endAll(link: HostLink, signal: AbortSignal): Promise<void> {
    await deps.endOn(link.hostId);
    await use.drivers.endAll(link, signal);
  }
  const leaving: ((tx: WriteTx, hostId: string, reason: LeaveReason) => void)[] = [];
  const hasCore = (hostId: string) => rows.find(hostId)?.core_version != null;
  const { isThere, remove } = placeOverLink({
    ...k,
    hasCore,
    keyOf: (hostId) => rows.find(hostId)?.host_key_sha256 ?? null,
    gone: (hostId) =>
      k.db.write((tx) => rows.update(tx, hostId, { core_state: 'none', core_version: null })),
  });
  const place = createPlaceCheck({
    ...{ rows, logger, isThere },
    keeps: (row) => alone()?.keeps(row) ?? false,
  });
  const left = (tx: WriteTx, hostId: string, reason: LeaveReason) => {
    for (const listener of leaving) listener(tx, hostId, reason);
  };
  /** "Run on its own" (C4). A host has none of it, so it is never set there. */
  const autonomy = late<AutonomyModule>('host autonomy');
  /** The kill switch that each host has of its own (§5.26). */
  const ownSwitch = late<HostRunsModule['ownSwitch']>('the kill switches of hosts');
  const alone = () => (autonomy.isSet() ? autonomy.get() : undefined);
  const registry = createHostRegistry({
    ...k,
    logger,
    rows,
    records,
    attempts,
    links,
    random,
    home,
    localName: hostname(),
    secrets: secrets.store,
    questions: secrets.questions,
    work: hostWorkOf(k.db.conn),
    metrics: use.metrics.of,
    probe: async (link, signal) => ({
      ...(await probeHost(link, k.clock, { bridged: use.bridged, signal })),
      ...(await use.traits(link)),
    }),
    async remove(link, signal) {
      const { hostId } = link;
      const row = rows.find(hostId);
      if (row?.core_version != null && !(await isThere(link, signal)))
        throw new KodaError('host.place_changed');
      await updates.cancel(hostId);
      if (row?.mode === 'remote-core' && row.core_version !== null) await cores.last(link, signal);
      await endAll(link, signal);
      await remove(link, signal);
      use.drivers.renew(link);
    },
    forgetting: (hostId, commit) =>
      signing.remove(
        (conn) => kept(conn, hostId),
        'system',
        (tx) => {
          for (const { table } of LOST_WITH_HOST)
            tx.conn.prepare(`delete from ${table} where target_key = ?`).run(hostId);
          for (const key of foldersOf(tx.conn, hostId))
            tx.conn.prepare('delete from trusted_folders where path = ?').run(key);
          k.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]);
          commit(tx);
        },
      ),
    asked: (hostId) => cores.retry(hostId),
    runtimes: offeredRuntimes,
    coreError: (hostId) => cores.status(hostId).error ?? alone()?.problem(hostId) ?? null,
    killSwitchOn: (hostId) => ownSwitch.isSet() && ownSwitch.get().of(hostId),
    installs: (hostId) => alone()?.installed(hostId) ?? 0,
    owed: (row, reachable) => alone()?.owed(row) ?? owedView(row, reachable),
    holds: (row) => alone()?.holds(row) ?? false,
    left,
    leaving: (tx, hostId) => alone()?.leaving(tx, hostId),
    modes: ['agentless', 'remote-core'],
  });
  const updated = late<CoreUpdates>('versions of the Cores on hosts');
  const cores = buildCoreLinks(k, { use, links, rows, secrets, updates: updated.get });
  const installs = {
    rows,
    links,
    jobs: createHostJobs(k),
    installer: use.installer,
    open: cores.open,
  };
  const updates = createCoreUpdates({
    ...{ ...k, ...installs, logger, cores },
    version: k.opened.appVersion,
    start: cores.startCore,
    issueKey: cores.issueKey,
    probe: async (id) => void (await probe(id)),
    wanted: (hostId) => waiting.some((waits) => waits(hostId)),
    automatic: !k.config.safeMode,
  });
  updated.set(updates);
  const runtimes = createHostRuntimes({
    ...{ ...k, ...installs },
    pin: hostRuntimePin,
    download: use.openRuntime,
  });
  const waiting: ((hostId: string) => boolean)[] = [];
  const probe = (id: string) =>
    registry.service.probe({ id: id as `hst_${string}` }, { principal: 'system', clientId: '' });
  const offs = [
    cores.onStatus((hostId, now, before) => {
      if (now.error === before.error) return;
      k.db.write((tx) => k.feed.append(tx, [{ topic: 'hosts', entityId: hostId, op: 'upsert' }]));
    }),
    k.bus.on('power.resumed', cores.nudge),
    k.bus.on('power.resumed', links.nudge),
    secrets.vault.onUnlocked(links.unlocked),
    k.bus.on('network.changed', ({ online }) => {
      if (!online) return;
      links.nudge();
      cores.nudge();
    }),
  ];
  k.bus.on('core.stopping', stop);
  function stop(): void {
    for (const off of offs.splice(0)) off();
    updates.stop();
    cores.stop();
    use.stop();
    registry.stop();
    closeSystem?.();
  }
  const { archive, forget } = registry.service;

  return {
    links,
    rows,
    /** The Cores that run on hosts (L24b §5.12). */
    cores,
    drivers: use.drivers,
    desk: use.desk,
    forwards: use.forwards,
    forwardAccess: use.forwardAccess,
    /** What the host has and where its folders are. It connects for that. */
    probe,
    /** What waits for the Core of a host. It is installed for that (L24b §4.3). */
    waitsForCore: (waits: (typeof waiting)[number]) => void waiting.push(waits),
    useCore: updates.use,
    /** Node or uv on a host, after the yes of a person (L24b §5.34). */
    runtimeOf: runtimes.program,
    /** A new session may work there. A hidden host is only a step on the way to another one. */
    requireTarget(id: string) {
      const row = rows.find(id);
      if (!servesWork(row) || row?.hidden) throw new KodaError('host.not_found');
    },
    boot: cores.boot,
    ...{ autonomy, ownSwitch, left, detail: registry.detail, abandoned: registry.abandoned },
    cleanupError: registry.cleanupError,
    /** Without the last link: this computer keeps nothing of it either (L02 §5.11). */
    async removeNow(link: HostLink, signal: AbortSignal) {
      await updates.cancel(link.hostId);
      await endAll(link, signal);
      await remove(link, signal);
    },
    /** Nobody uses the Core of this host again. Its row is about to go with the database. */
    forgotten: (hostId: string) =>
      k.db.write((tx) => rows.update(tx, hostId, { cleanup_pending: true })),
    services: {
      hosts: {
        ...registry.service,
        ...use.services,
        ...updates.services,
        ...runtimes.services,
        async archive(input: Parameters<typeof archive>[0], caller: Parameters<typeof archive>[1]) {
          const answer = await archive(input, caller);
          use.forwards.drop(input.id, caller.principal);
          return answer;
        },
        async forget(input: Parameters<typeof forget>[0], caller: Parameters<typeof forget>[1]) {
          const answer = await forget(input, caller);
          use.forwards.drop(input.id, caller.principal);
          return answer;
        },
      },
    },
    /** The same hosts as the screens of Code know them (L20 §3.3). */
    codeHosts: () =>
      registry.all().map(({ id, name, kind, address, status }) => ({
        id,
        name,
        kind,
        status,
        ...(address === undefined ? {} : { address }),
      })),
    counts: registry.counts,
    sandboxFound: registry.sandboxFound,
    onStatus: links.onStatus,
    /** Called in the transaction in which what Koda has on a host stops being its own. */
    onLeft: (listener: (typeof leaving)[number]) => void leaving.push(listener),
    start: () => {
      updates.start();
      cores.start();
      registry.start({ dial: !k.config.safeMode });
    },
    stop,
  };
}
export type HostLinks = ReturnType<typeof buildHostLinks>;
