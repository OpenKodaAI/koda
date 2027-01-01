import { workspaceRewindFiles, type EngineRuns, type RewindFiles } from '../../engine';
import type { HostDriver } from '../../hosts';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import { rootsGuard, rulesOf } from '../../workspace';
import { blobReader } from './engine-runs';
import { addedDenyEntries } from './guardrails';
import type { M3Area } from './m3';
import { createHostGround } from './m10-host-ground';
import { keepHosts } from './m10-host-keep';
import { hostCheckouts } from './m10-host-checkouts';
import { hostInstructions } from './m10-host-instructions';
import { hostNetwork } from './m10-host-network';
import { START_FAILED } from './m10-host-sandbox';
import { servesWork } from './m10-host-use';
import type { HostLinks } from './m10-hosts';
import type { HostRuns } from './m10-tool-scope';
import { buildHostWorkspaces } from './m10-workspaces';
import type { RunnerArea } from './runner';
import { trackHostChanges } from './taint-writes';
import type { Kernel } from './types';

/** Runs that work on an SSH host: their folders, their files and their wait for it (L24b §5.7). */

const AT_WORK = `('queued', 'running', 'waiting_approval', 'waiting_input', 'held')`;

export interface HostRunsDeps {
  hosts: HostLinks;
  m3: Pick<M3Area, 'procs' | 'guardrails' | 'safety'>;
  secrets: Secrets;
  storage: Pick<Storage, 'blobs'>;
  engine: Pick<EngineRuns, 'transitions' | 'scheduler'>;
  runner: Pick<RunnerArea, 'driver' | 'heldByHost' | 'askEgress'>;
}

export function buildHostRuns(k: Kernel, deps: HostRunsDeps) {
  const { hosts, engine, runner } = deps;
  const { links, rows, drivers } = hosts;
  const { conn } = k.db;
  const hostOf = conn.prepare('select host_id from runs where id = ?').pluck();
  const statusOf = conn.prepare('select status from runs where id = ?').pluck();
  const wanted = conn
    .prepare(`select distinct host_id from runs where host_id is not null and status in ${AT_WORK}`)
    .pluck();

  const ground = createHostGround({
    rows,
    drivers,
    extra: addedDenyEntries(k),
    vaultUnlocked: () => deps.secrets.vault.state() === 'unlocked',
    clock: k.clock,
  });
  const instructions = hostInstructions(k, deps.m3);
  const files = buildHostWorkspaces(k, {
    hosts,
    targets: deps.m3.procs.targets,
    secrets: deps.secrets.store,
    around: {
      egress: deps.m3.procs.egress,
      taint: deps.m3.procs.shellTaint,
      network: hostNetwork(k, {
        killEngaged: deps.m3.procs.killEngaged,
        nameOf: (hostId) => rows.find(hostId)?.name ?? hostId,
        ask: runner.askEgress,
      }),
      found: (hostId, what) =>
        hosts.sandboxFound(
          hostId,
          what === 'no_relay' ? { relay: false } : { mechanism: null, reasonKey: START_FAILED },
        ),
      async changed(place, look) {
        let found: ReturnType<typeof look> | undefined;
        const once = () => (found ??= look());
        await trackHostChanges(k, deps.m3.guardrails, place, once);
        if (instructions.wanted(place.runId)) instructions.changed(place, await once());
      },
    },
  });

  /** An agent does not read what nobody has reviewed. The Core and a person read everything. */
  const workspaceOf: typeof files = (hostId, options) =>
    options.principal?.startsWith('agent:')
      ? instructions.guarded(hostId, files(hostId, options))
      : files(hostId, options);

  /** The run gives its place to another one until its host is back (L06 row 31). */
  function holdRun(runId: string): void {
    if (statusOf.get(runId) !== 'running') return;
    engine.transitions.apply(runId, 'condition', 'system', { holdReason: 'offline' });
    runner.heldByHost(runId);
  }

  const reach: HostRuns['reach'] = async ({ id, hostId }, signal) => {
    const source = drivers.of(hostId);
    for (let silent = 0; ;) {
      if (!servesWork(rows.find(hostId))) throw new KodaError('host.not_found');
      const there = await meet(hostId, signal).then(
        () => ready(hostId),
        () => false,
      );
      if (there) return source.driver(signal);
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      if (links.status(hostId).state === 'online' && (silent += 1) > 1)
        throw new KodaError('host.offline');
      holdRun(id);
      await source.whenUp(signal);
      if ((await runner.driver.untilRunning(id, signal)) !== 'running')
        throw new KodaError('rpc.cancelled');
    }
  };

  /** Runs that already asked for their host. One that a person disconnected stays that way. */
  const asked = new Set<string>();
  const ready = (hostId: string) =>
    links.status(hostId).state === 'online' && !!rows.find(hostId)?.capabilities?.folders;

  /** The first time, Koda also has to learn where the folders of the host are. */
  async function meet(hostId: string, signal?: AbortSignal): Promise<void> {
    // The connection comes first: it can find that the host is not where it was (R5349).
    await links.need(hostId, signal);
    if (!rows.find(hostId)?.capabilities?.folders) await hosts.probe(hostId);
  }

  /** The driver of a host for work without a run, however long it takes until the host is there. */
  async function up(hostId: string, signal: AbortSignal): Promise<HostDriver> {
    const hold = links.hold(hostId);
    try {
      return await untilUp(hostId, signal);
    } finally {
      hold.release();
    }
  }
  async function untilUp(hostId: string, signal: AbortSignal): Promise<HostDriver> {
    for (let silent = 0; ;) {
      if (!servesWork(rows.find(hostId))) throw new KodaError('host.not_found');
      const there = await meet(hostId, signal).then(
        () => ready(hostId),
        () => false,
      );
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      if (there) return drivers.of(hostId).driver(signal);
      // It is connected and does not say where its folders are.
      if (links.status(hostId).state === 'online' && (silent += 1) > 1)
        throw new KodaError('host.offline');
      await drivers.of(hostId).whenUp(signal);
    }
  }

  function ask(runId: string, hostId: string): void {
    if (asked.has(runId) || !servesWork(rows.find(hostId))) return;
    asked.add(runId);
    // The scheduler reads this inside its transaction, and a new state of a link is written.
    k.clock.setTimer(0, () => {
      // The host says what is wrong, and the run waits.
      meet(hostId).then(poke, () => undefined);
    });
  }

  let stopped = false;
  const poke = () => {
    if (!stopped) engine.scheduler.poke();
  };
  const checkouts = hostCheckouts(k, {
    ...{ ground, instructions, done: poke },
    scope: deps.m3.guardrails.scope,
    driver: (hostId) => up(hostId, new AbortController().signal),
    files: (hostId, roots) =>
      files(hostId, { guard: rootsGuard(roots), principal: null, bare: true }),
  });
  const ended = (id: string) =>
    ['completed', 'failed', 'cancelled'].includes(statusOf.get(id) as string);
  const keep = keepHosts(k, hosts, () => {
    const over = (id: string) => hostOf.get(id) === undefined || ended(id);
    for (const id of asked) if (over(id)) asked.delete(id);
    checkouts.sweep(over);
    return wanted.all() as string[];
  });
  const unlisten = links.onStatus((_id, now, before) => {
    if (now.state !== before.state && now.state === 'online') poke();
  });
  k.bus.on('core.stopping', stop);
  function stop(): void {
    stopped = true;
    unlisten();
    keep.stop();
  }

  /** The files of a rewind on a host (L06 §5.13). */
  function rewindFiles(hostId: string): RewindFiles {
    return workspaceRewindFiles({
      readBlob: blobReader(deps.storage),
      workspaceFor(path) {
        const rules = rulesOf(path);
        if (!rules.isAbsolute(path))
          throw new KodaError('guardrail.outside_scope', { detail: 'rewind path is not absolute' });
        const roots = [rules.dirname(path)];
        return workspaceOf(hostId, {
          // The driver of the call has looked at the folders before the path is compared.
          guard: (real, access) => {
            const { denylist, caseInsensitive } = ground.machine(hostId);
            const now = { readRoots: roots, writeRoots: roots, denylist: denylist() };
            return rootsGuard({ ...now, caseInsensitive })(real, access);
          },
          principal: null,
          driver: async (signal) => {
            const driver = await drivers.of(hostId).driver(signal);
            await ground.look(hostId, driver);
            return driver;
          },
        });
      },
    });
  }

  return {
    /** What an agent that works there is told about its computer (L07 §5.1 row 4). */
    about(hostId: string) {
      const row = rows.find(hostId);
      // Commands run in bash where the host has one.
      return {
        os: row?.capabilities?.os ?? 'unknown',
        shell: 'bash or sh',
        hostAlias: row?.name ?? 'unknown',
      };
    },
    /** The instructions of its project, as they were when the run began. */
    instructionsOf: checkouts.of,
    clock: k.clock,
    ground,
    workspaceOf,
    reach,
    up,
    holdRun,
    rewindFiles,
    /** Connects a host, and learns what it has when nobody looked yet. */
    meet,
    /** Whether the host of a run is away, or its checkout is not read yet. It is asked for once, for each run. */
    away(runId: string): boolean {
      const hostId = hostOf.get(runId) as string | null | undefined;
      // A host with a Core of its own does the work there, without this link.
      if (!hostId || rows.find(hostId)?.mode === 'remote-core') return false;
      if (ready(hostId)) return checkouts.waits(runId);
      ask(runId, hostId);
      return true;
    },
    /** Runs that the last Core left want their hosts back. */
    start: keep.look,
    stop,
  };
}
export type HostRunsService = ReturnType<typeof buildHostRuns>;
