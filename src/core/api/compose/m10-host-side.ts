import { inBackground } from '../../kernel';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import type { Principal } from '@koda/contracts/principal';
import type { KillSwitchService } from '../../guardrails';
import {
  createHostLinkServer,
  createLinkState,
  linkServices,
  type HostlinkServices,
  type SystemV1Services,
} from '../../host-side/link';
import type { HostHome } from '../../host-side/home';
import { compatibilityOf } from '../../link';
import type { RecoveryFacade } from '../routes/recovery';
import type { AloneArea } from './m10-autonomy';
import type { offlineRuns } from './m10-host-offline';
import type { CoreOverrides, HostSide, Kernel } from './types';

/** The half of Koda that only runs on a host (L24b §2.7, §5.14). A desktop has none of it. */

export interface HostSideArea extends HostSide {
  /** The desktop is there now. */
  linked(): boolean;
  /** Since when. */
  linkedAt(): number | undefined;
  /** All that this host has sent so far is there. False: the link is gone, or it stands still. */
  arrived(): Promise<boolean>;
  stop(): void;
}

const KEY_BYTES = 32;
/** A picture of a take-over is a few hundred kilobytes. A link this slow shows nothing useful. */
const ARRIVED_MS = 10_000;

/**
 * `data/link.key`. A file that others may read or that is a link is not a key. On Windows the
 * installer sets who may read it, and there is no mode to check (R5073).
 */
function keyFile(path: string, posix: boolean): Uint8Array | undefined {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || (posix && (stat.mode & 0o077) !== 0)) return undefined;
    const key = readFileSync(path);
    return key.length === KEY_BYTES ? key : undefined;
  } catch {
    return undefined;
  }
}

export function buildHostSide(
  k: Kernel & { instanceId: string },
  deps: {
    killSwitch: Pick<KillSwitchService, 'isEngaged' | 'engage' | 'release' | 'onAsked'>;
    recovery: RecoveryFacade;
    system: Required<Pick<SystemV1Services, 'version' | 'metrics'>>;
    running(): number;
    offline: ReturnType<typeof offlineRuns>;
    speaks?: CoreOverrides['speaks'];
    /** The rest of `hostlink.*`, from the areas that own it. */
    services?: HostlinkServices;
    /** What it does while its desktop is away (§5.33). */
    alone?: AloneArea | undefined;
    /** What this host asks its desktop for (L24b §5.19). */
    home?: Pick<HostHome, 'onLink' | 'onHello'>;
    /** The agent programs of this host (L05 §5.14.3). */
    logins: { look(): Promise<void>; services: Pick<HostlinkServices, 'runtimes'> };
  },
): HostSideArea | undefined {
  const namespace = k.config.hostNamespace;
  if (namespace === undefined) return undefined;
  const { killSwitch, recovery, alone } = deps;
  const logger = k.logger.child({ module: 'host-link' });
  const desktop: Principal = `host:${namespace}`;
  const { speaks = {} } = deps;
  const contractVersion = () => speaks.contractVersion ?? CONTRACT_VERSION;
  const schemaVersion = k.opened.schemaHead ?? '';
  const state = createLinkState(k.db);
  // Everybody but the desktop is somebody on this host: a paired device in its room (R5616).
  killSwitch.onAsked((by) => {
    if (by !== desktop) state.switchedHere();
  });
  const listeners = new Set<(drain: boolean) => void>();
  // After the answer to the one who asked is on its way.
  const exit = (drain: boolean) =>
    void k.clock.setTimer(0, () => {
      for (const listener of listeners) listener(drain);
    });
  const active = () =>
    k.db.conn
      .prepare(
        `select id from runs where status in
           ('queued', 'held', 'running', 'waiting_approval', 'waiting_input') order by queue_ord`,
      )
      .pluck()
      .all() as string[];
  const own = linkServices({
    ...{ state, desktop, schemaVersion, exit },
    killSwitch: {
      engaged: () => killSwitch.isEngaged(),
      here: () => (killSwitch.isEngaged() ? state.heldHere() : undefined),
      async set(engaged, by, seen = 0) {
        await (engaged
          ? killSwitch.engage(by)
          : killSwitch.release(by, (tx) => state.liftHere(tx, seen)));
      },
    },
    runs: { active },
    dataDirId: k.instanceId,
    changeSeqHead: () => k.feed.head(),
    offlinePaused: () => [
      ...new Set([
        ...deps.offline.still(state.offlinePaused()),
        ...(alone?.autonomy.paused() ?? []),
      ]),
    ],
    vault: () => alone?.vault.state() ?? 'none',
    vaultTold: () => alone?.vault.told(),
  });
  const server = createHostLinkServer({
    ...(deps.home ? { onLink: (channel) => deps.home?.onLink(channel) } : {}),
    ...{ clock: k.clock, logger, namespace, state },
    key: () =>
      keyFile(join(k.opened.layout.root, 'link.key'), k.ports.runtime.platform !== 'win32'),
    meta: {
      get contractMajor() {
        return compatibilityOf(contractVersion());
      },
      get schemaVersion() {
        return speaks.schemaVersion ?? schemaVersion;
      },
    },
    runs: { running: deps.running },
    staysUp: () => alone?.autonomy.staysUp() ?? false,
    pauseOffline: deps.offline.pause,
    services: {
      v1: {
        ...deps.system,
        version: (input, options) => {
          const known = deps.system.version(input, options);
          if (known instanceof Promise) return known;
          const coreVersion = speaks.coreVersion ?? known.coreVersion;
          return { ...known, coreVersion, contractVersion: contractVersion() };
        },
        listRuns: ({ states }) => recovery.listRuns(states),
        stopRuns: ({ runIds }) => recovery.stopRuns(runIds, desktop),
      },
      hostlink: {
        ...deps.services,
        ...deps.logins.services,
        ...alone?.services,
        ...own,
        async hello(...asked) {
          const answer = await own.hello(...asked);
          // From here on the desktop answers what the runs here want to read.
          deps.home?.onHello();
          inBackground(k.logger, 'logins of this host', () => deps.logins.look());
          return answer;
        },
      },
    },
    refused: () =>
      void k.db.write((tx) =>
        k.events.append(tx, {
          name: 'host.link_auth_failed',
          principal: 'system',
          audit: true,
          payload: { hostId: 'hst_local', side: 'desktop' },
          entityKind: 'host',
          entityId: 'hst_local',
        }),
      ),
    exit: () => exit(true),
  });
  return {
    accept: (ws) => server.accept(ws),
    linked: () => server.live !== undefined,
    linkedAt: () => server.since,
    arrived: () => server.live?.answers(ARRIVED_MS) ?? Promise.resolve(false),
    onExit: (listener) => void listeners.add(listener),
    stop: () => server.stop(),
  };
}
