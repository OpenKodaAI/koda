import { randomBytes } from 'node:crypto';
import type { WebSocket } from 'ws';
import { hostServesContract, type LinkMeta } from '@koda/contracts/link';
import type { CancelTimer, Clock, Logger } from '../../kernel';
import {
  challengeDesktop,
  LINK_CLOSE,
  linkRouter,
  openChannel,
  serveLink,
  wireOf,
  type LinkChannel,
} from '../../link';
import type { HostlinkServices, HostRunStates, SystemV1Services } from './ports';
import { createOfflineLimit } from './offline';
import { createSlot } from './slot';
import type { LinkState } from './state';

/** The host's end of the link (L24b §5.14): it proves itself, checks its desktop and serves it. */

/** Between two looks at a host that wants to end but still has a run. */
const IDLE_AGAIN_MS = 60_000;
/** A timer cannot wait longer than 24 days. */
const LONGEST_WAIT_MS = 86_400_000;

export interface HostLinkDeps {
  clock: Clock;
  logger: Logger;
  namespace: string;
  /** `data/link.key`. Undefined when the file is not there or not ours alone. */
  key(): Uint8Array | undefined;
  meta: LinkMeta;
  state: LinkState;
  runs: Pick<HostRunStates, 'running'>;
  /** Stops the runs when the offline limit is over (L24b §5.26). */
  pauseOffline(): string[];
  /** Installed automations keep the Core up (L24b §5.13). */
  staysUp(): boolean;
  services: { hostlink: HostlinkServices; v1: SystemV1Services };
  /** Audit row of a wrong proof on this side. */
  refused(): void;
  /** Ends this Core after a drain. */
  exit(): void;
  /** Runs with each new link, before its first call. */
  onLink?: (channel: LinkChannel, desktop: LinkMeta) => void;
}

export interface HostLinkServer {
  /** One connection of the socket or the port. Resolves when it is the link, or when it is over. */
  accept(ws: WebSocket): Promise<void>;
  readonly live: LinkChannel | undefined;
  /** When the live one came. */
  readonly since: number | undefined;
  stop(): void;
}

export function createHostLinkServer(deps: HostLinkDeps): HostLinkServer {
  const { clock, logger, state, meta } = deps;
  const slot = createSlot(logger);
  const open = new Set<WebSocket>();
  let stopped = false;
  let cancelIdle: CancelTimer = () => undefined;
  let cameAt: number | undefined;
  const router = linkRouter(
    hostServesContract,
    { system: { v1: deps.services.v1 }, hostlink: deps.services.hostlink },
    'host.unsupported_operation',
  );

  /** The Core ends by itself when nobody has needed it for long enough (L24b §5.13). */
  function watchIdle(): void {
    cancelIdle();
    if (stopped || slot.live()) return;
    const limit = state.get('idleExitMs');
    // Before the first `hello` nobody said how long. The desktop that started it is on its way.
    if (limit === undefined) return;
    const left = (state.get('lastLinkedAt') ?? clock.now()) + limit - clock.now();
    if (left > 0) {
      cancelIdle = clock.setTimer(Math.min(left, LONGEST_WAIT_MS), watchIdle);
      return;
    }
    if (deps.staysUp() || deps.runs.running() > 0) {
      cancelIdle = clock.setTimer(IDLE_AGAIN_MS, watchIdle);
      return;
    }
    logger.info('nobody needs this host Core any more');
    deps.exit();
  }
  slot.onFree(watchIdle);
  watchIdle();
  const offline = createOfflineLimit({
    ...{ clock, state, logger, pause: deps.pauseOffline },
    linked: () => slot.live() !== undefined,
  });
  slot.onFree(offline.watch);
  offline.watch();

  /** An installed automation must not fire for a desktop that cannot tell it to stop (§5.22). */
  const mismatched = (desktop: LinkMeta) =>
    desktop.contractMajor !== meta.contractMajor || desktop.schemaVersion < meta.schemaVersion;

  async function greet(ws: WebSocket): Promise<void> {
    const wire = wireOf(ws, clock);
    const key = deps.key();
    if (!key || stopped) return wire.close(key ? LINK_CLOSE.shutdown : LINK_CLOSE.auth);
    const checked = await challengeDesktop(wire, {
      ...{ clock, key, namespace: deps.namespace, meta },
      random: (size) => randomBytes(size),
    });
    if (!checked.ok) {
      logger.warn('a connection to the link socket did not prove itself', { end: checked.end });
      // One that only connects and leaves tried nothing.
      if (checked.end === 'proof') deps.refused();
      return;
    }
    state.seen(clock.now());
    const channel = openChannel(wire, clock);
    channel.onPong(() => state.seen(clock.now()));
    if (!(await slot.take(channel))) return logger.info('a second desktop asked for the link');
    if (stopped) return channel.close(LINK_CLOSE.shutdown);
    cameAt = clock.now();
    cancelIdle();
    if (mismatched(checked.value)) state.quiesce(true);
    deps.onLink?.(channel, checked.value);
    serveLink(channel, router, { clock, logger });
  }

  return {
    async accept(ws) {
      open.add(ws);
      ws.once('close', () => open.delete(ws));
      try {
        await greet(ws);
      } catch (error) {
        logger.error('a link could not start', { error });
        ws.terminate();
      }
    },
    get live() {
      return slot.live();
    },
    get since() {
      return slot.live() && cameAt;
    },
    stop() {
      stopped = true;
      cancelIdle();
      offline.stop();
      slot.live()?.close(LINK_CLOSE.shutdown);
      for (const ws of open) if (ws.readyState !== ws.CLOSING) ws.terminate();
    },
  };
}
