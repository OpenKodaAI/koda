import { basename } from 'node:path';
import {
  builtInDenylist,
  expandDenyEntries,
  hostMachine,
  type HostGround,
  type MachineFacts,
} from '../../guardrails';
import type { HostDriver, HostWorkSource } from '../../hosts';
import { KodaError, type Clock } from '../../kernel';
import { realpathOnHost, rulesOf } from '../../workspace';
import { createDeniedPlaces } from './m10-host-denied';
import { makeRoom, movedFolders, osOf, tempOf, type HostPlace } from './m10-host-platform';
import type { HostLinks } from './m10-hosts';

/** Where the work of an agent on an SSH host is, and what the policy knows of that host (L09 §5.9). */

const LOOK_AGAIN_MS = 60_000;
const NOWHERE: HostPlace = { os: 'linux', home: '/nonexistent' };

export interface HostGroundDeps {
  rows: Pick<HostLinks['rows'], 'find'>;
  drivers: { of(hostId: string): Pick<HostWorkSource, 'driver'> };
  /** The entries that a person added to the denylist. */
  extra(): string[];
  vaultUnlocked(): boolean;
  clock: Clock;
}

interface Seen {
  driver: HostDriver;
  at: number;
  entries: string;
}

/**
 * The folder of an agent on a host. It keeps the name of the folder here, and a part of the id
 * tells two agents with folders of one name apart.
 */
const nameOf = (agent: { id: string; outputDir: string }) =>
  `${basename(agent.outputDir.replace(/\\/g, '/')) || 'agent'}-${agent.id.slice(-6).toLowerCase()}`;

export function createHostGround(deps: HostGroundDeps) {
  const seen = new Map<string, Seen>();
  const places = createDeniedPlaces();
  const links = new Map<string, Map<string, string>>();
  /** Folders of runs that were made over a connection. */
  const made = new WeakMap<HostDriver, Set<string>>();

  function rowOf(hostId: string) {
    const row = deps.rows.find(hostId);
    if (!row) throw new KodaError('host.not_found');
    return row;
  }
  /** What the host said at its last probe. Nothing works on a host before the first one. */
  function homeOf(hostId: string): HostPlace {
    const caps = rowOf(hostId).capabilities;
    if (!caps?.folders) throw new KodaError('host.offline');
    return { ...caps.folders, os: osOf(caps) };
  }

  /**
   * What tells this machine from another one that the host may lead to later. A new address of a
   * machine with the same key is the same machine. The user's own `ssh` keeps the key for itself.
   */
  function machineOf(hostId: string): string {
    const row = rowOf(hostId);
    return row.host_key_sha256 ?? JSON.stringify([row.address, row.port, row.ssh_config_alias]);
  }

  function entriesOf(hostId: string): string[] {
    const place = homeOf(hostId);
    const { home, os } = place;
    const mine = (path: string) =>
      rulesOf(path) === rulesOf(home) && rulesOf(home).isAbsolute(path);
    return [
      ...builtInDenylist(home, os, `${home}/.koda`, movedFolders(place)),
      ...expandDenyEntries(deps.extra(), home).filter(mine),
    ];
  }

  function groundOf(hostId: string): HostGround {
    const { home, os } = homeOf(hostId);
    const entries = entriesOf(hostId);
    return {
      home,
      os,
      links: [...(links.get(hostId) ?? [])],
      denylist: [...new Set([...entries, ...places.of(hostId, machineOf(hostId), entries)])],
    };
  }

  /** The folder of an agent, and the one for the temporary files of a run. */
  function folders(hostId: string, agent: { id: string; outputDir: string }, runId: string | null) {
    // An old session of a host that is gone can still be read, and nothing works there.
    const row = deps.rows.find(hostId);
    const place = row?.capabilities?.folders ? homeOf(hostId) : NOWHERE;
    const rules = rulesOf(place.home);
    const work = row?.default_dir ?? rules.join(place.home, 'koda');
    return {
      outputDir: rules.join(work, 'agents', nameOf(agent)),
      tempDir: runId === null ? null : rules.join(tempOf(place), `koda-${runId}`),
    };
  }

  async function look(hostId: string, driver: HostDriver): Promise<void> {
    const entries = entriesOf(hostId);
    const key = entries.join('\n');
    const last = seen.get(hostId);
    const at = deps.clock.now();
    if (last?.driver === driver && last.entries === key && at - last.at < LOOK_AGAIN_MS) return;
    const machine = machineOf(hostId);
    const [now, noted] = await Promise.all([
      Promise.all(entries.map((path) => realpathOnHost(driver.files, path))),
      driver.boxes.leads(entries),
    ]);
    entries.forEach((entry, i) =>
      places.add(hostId, machine, entry, [now[i] ?? entry, ...(noted[i] ?? [])]),
    );
    places.check(hostId, machine, entries);
    seen.set(hostId, { driver, at, entries: key });
  }

  return {
    look,
    machine: (hostId: string): MachineFacts => hostMachine(groundOf(hostId), deps.vaultUnlocked),
    folders,
    /**
     * Before a call of a run: what the folders of the host lead to now, and the folders of the run.
     * A denied folder that became a link elsewhere is known within a minute.
     */
    async ready(
      hostId: string,
      run: { outputDir: string | null; tempDir: string | null },
      driver: HostDriver,
      signal: AbortSignal,
    ): Promise<void> {
      await look(hostId, driver);
      const known = made.get(driver) ?? new Set<string>();
      made.set(driver, known);
      const wanted = [run.outputDir, run.tempDir].filter((path) => path !== null);
      const key = wanted.join('\n');
      if (known.has(key)) return;
      const { outputDir } = run;
      await makeRoom(driver, run, signal);
      const leads = links.get(hostId) ?? new Map<string, string>();
      links.set(hostId, leads);
      const own = [tempOf(homeOf(hostId)), ...(outputDir === null ? [] : [outputDir])];
      const real = await Promise.all(own.map((path) => realpathOnHost(driver.files, path)));
      own.forEach((path, i) => {
        if (real[i] === undefined || real[i] === path) leads.delete(path);
        else leads.set(path, real[i]);
      });
      known.add(key);
    },
  };
}
export type HostGroundService = ReturnType<typeof createHostGround>;
