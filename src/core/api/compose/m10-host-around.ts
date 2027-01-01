import type { EgressListener, EgressProxy } from '../../egress-proxy';
import { doorVariables, type HostCommand, type HostWay } from '../../hosts';
import { isKodaError, KodaError } from '../../kernel';
import { cacheEnv, hostFence } from '../../sandbox';
import type { HostAround, HostProcessEnv } from '../../workspace';
import type { HostNetwork } from './m10-host-network';
import type { ShellNetworkTaint } from './sandboxed-spawner';

/**
 * What a command of an agent has around it on a host without a Core of its own (L09 §5.10, L24b
 * §5.7): the sandbox of the host, the way to the proxy of this computer, and afterwards the look at
 * what the command did. The parts on the host are those of its driver.
 */

/** Where commands may work. Without a run there is nobody whose network they could use. */
export interface HostRoom {
  read: readonly string[];
  write: readonly string[];
  denylist: readonly string[];
  run?: { runId: string; agentId: string; tempDir: string };
}

export interface HostAroundDeps {
  egress: Pick<EgressProxy, 'open'>;
  taint: ShellNetworkTaint;
  network: HostNetwork;
  homeOf(hostId: string): string;
  /** Whether the server of the host lets it connect back in the way that the door needs. */
  relays(hostId: string): boolean;
  /** What a command found out about the sandbox of its host. */
  found(hostId: string, what: 'no_sandbox' | 'no_relay'): void;
  /** Marks the files that a command changed. It asks the host only when a mark can change. */
  changed(
    place: { runId: string; hostId: string },
    files: () => Promise<{ path: string; sha256: string }[]>,
  ): Promise<void>;
}

/** The code of the launcher when it started no command, next to a file that says so. */
const NOT_STARTED = 125;
/** The proxy of Koda was not there to name them. */
const EVERY_HOST = ['*'];

type Call = Parameters<NonNullable<HostProcessEnv['around']>>[0];
type Door = { at: number; close(): Promise<void> };

export function hostAround(
  deps: HostAroundDeps,
  hostId: string,
  room: HostRoom,
): NonNullable<HostProcessEnv['around']> {
  const { run } = room;
  const place = run && { runId: run.runId, hostId };
  const roots = room.write;
  const cache = run && `${run.tempDir}/cache`;

  /** A command without a sandbox may have read and changed anything. */
  function bare({ id, command, driver: { boxes } }: Call): HostAround {
    let tainted = false;
    let looked = false;
    return {
      command: boxes.noted(id, command, { roots, quiet: cache ? [cache] : [] }),
      egress: null,
      again: () => Promise.resolve(),
      async after(driver) {
        if (!place) return;
        if (!tainted) deps.taint.connected(place.runId);
        tainted = true;
        if (!driver || looked) return;
        await deps.changed(place, () => driver.boxes.changed(id));
        looked = true;
      },
    };
  }

  async function boxed({ id, command, opts, driver }: Call): Promise<HostAround> {
    const free = !!place && deps.network.take(place, command);
    let listener: EgressListener | undefined;
    let door: Door | undefined;
    const close = async () => {
      // The link is often gone already, and the door with it.
      await door?.close().catch(() => undefined);
      door = undefined;
      await listener?.close();
    };

    async function wayOut(): Promise<HostWay> {
      if (free) return 'host';
      if (!run || !deps.relays(hostId)) return 'none';
      if (!(await driver.boxes.relay())) {
        deps.found(hostId, 'no_relay');
        return 'none';
      }
      const { runId, agentId } = run;
      const stepId = opts.stepId ? { stepId: opts.stepId } : {};
      listener = await deps.egress.open({ runId, agentId, ...stepId });
      try {
        door = await driver.boxes.door(id, listener.port);
        return { door: door.at };
      } catch (error) {
        await close();
        listener = undefined;
        if (!isKodaError(error) || error.code !== 'host.forwarding_denied') throw error;
        deps.found(hostId, 'no_relay');
        return 'none';
      }
    }

    const env: HostCommand['env'] = { ...command.env, ...(cache ? cacheEnv(cache) : {}) };
    let way: HostWay;
    let confined: HostCommand;
    try {
      way = await wayOut();
      if (listener && door) Object.assign(env, doorVariables(listener.proxyUrl, door.at));
      confined = await driver.boxes.confined(
        id,
        { ...command, env },
        {
          fence: hostFence(room, deps.homeOf(hostId)),
          way,
          quiet: cache ? [cache] : [],
          terminal: opts.pty !== undefined,
        },
      );
    } catch (error) {
      await close();
      throw error;
    }

    const at = door?.at;
    const reached = () => free || (listener?.connected() ?? false);
    let blocked = false;
    let over = false;
    let shut: Promise<void> | undefined;
    const put = () =>
      (shut ??= close().then(() => {
        if (place && reached()) deps.taint.connected(place.runId);
      }));
    return {
      command: confined,
      egress: {
        connected: reached,
        blockedHosts: () => listener?.blockedHosts() ?? (blocked ? EVERY_HOST : []),
      },
      async again(next) {
        if (!listener || shut) return;
        door = await next.boxes.door(id, listener.port, at).catch((error: unknown) => {
          if (isKodaError(error) && error.code === 'host.offline') throw error;
          // Somebody else has the port now. The command goes on, without a way out.
          return undefined;
        });
      },
      async after(host, exitCode) {
        await put();
        if (!host || over) return;
        const said = await host.boxes.said(id);
        if (exitCode === NOT_STARTED && said.refused) {
          over = true;
          if (said.failed) deps.found(hostId, 'no_sandbox');
          throw new KodaError('guardrail.denied', { params: { reason: 'sandbox_unavailable' } });
        }
        if (said.blocked && !blocked) {
          blocked = true;
          if (place) deps.network.missed({ ...place, stepId: opts.stepId ?? null }, command);
        }
        if (place) await deps.changed(place, () => host.boxes.changed(id));
        over = true;
      },
    };
  }

  return async (call) => {
    const { sandboxed, owner, runId, stepId } = call.opts;
    if (sandboxed) return boxed(call);
    return owner === 'tool' && runId && stepId ? bare(call) : null;
  };
}
