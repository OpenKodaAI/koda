import type { KeyPair } from '@koda/noise';
import type { RemoteReach, RemoteServerState } from '@koda/contracts/views/remote';
import type { EventPayload } from '@koda/contracts/events';
import { publishEvent, type Db, type EventPublisher } from '../db';
import { inBackground, KodaError, asKodaError, type CancelTimer, type Logger } from '../kernel';
import { checkReach, type ReachConfig } from './addresses';
import { openFront, type Front, type FrontDeps } from './front';
import { coreKeys } from './keys';
import type { RelayState } from './ports';
import { serverStep, type ServerEvent } from './states';
import { createTailscaleWait } from './tailscale-wait';

/** The one server of remote access and its states (L24 §4.1). One change runs at a time. */

const DAY_MS = 86_400_000;
type StopReason = EventPayload<'remote.server_stopped'>['reason'];

export interface ServerDeps extends EventPublisher, Omit<FrontDeps, 'relayChanged' | 'patient'> {
  db: Db;
  logger: Logger;
  /** Ends every connection, before the sockets close. */
  closeAll(): void;
  /** A pairing cannot go on without a server. A new bind of the same address does not end it. */
  stopPairing(): void;
  /** Once a day while the server listens. */
  daily(): void;
  /** It listens now, perhaps long after somebody asked for it. */
  opened(): void;
  changed(): void;
}

export function createServer(deps: ServerDeps) {
  const { clock } = deps;
  let state: RemoteServerState = 'off';
  let config: ReachConfig | undefined;
  let keys: KeyPair | undefined;
  let front: Front | undefined;
  let relay: RelayState | undefined;
  let error: KodaError | undefined;
  let cancelDaily: CancelTimer | undefined;
  const wait = createTailscaleWait(clock);
  let queue: Promise<unknown> = Promise.resolve();
  /** The database is closed or will be at once. Nothing is written or opened any more. */
  let dead = false;

  function run<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  }
  function step(event: ServerEvent, why?: KodaError): boolean {
    if (dead) return false;
    const next = serverStep(state, event);
    if (!next) return false;
    state = next;
    error = next === 'error' ? why : undefined;
    deps.changed();
    if (next === 'listening') deps.opened();
    return true;
  }
  function tell(reach: RemoteReach, stopped?: StopReason): void {
    if (dead) return;
    // The server opens or closes also when nobody can be told.
    inBackground(deps.logger, 'the event of the server', () =>
      deps.db.write((tx) => {
        if (stopped)
          publishEvent(deps, tx, 'remote.server_stopped', 'system', { reach, reason: stopped });
        else {
          const port = config?.port ?? 0;
          publishEvent(deps, tx, 'remote.server_started', 'system', { reach, port });
        }
      }),
    );
  }
  function everyDay(): void {
    cancelDaily = clock.setTimer(DAY_MS, () => {
      everyDay();
      inBackground(deps.logger, 'the daily work of remote access', deps.daily);
      inBackground(deps.logger, 'the look at the certificate', () => run(look));
    });
  }
  /** Whether the way in is still a good one: its certificate, or the tailnet that stands for it. */
  async function look(): Promise<void> {
    if (state !== 'listening' || !front) return;
    const { certificate } = front;
    try {
      if (!(await front.renew())) return await reopen();
      deps.changed();
    } catch (problem) {
      const why = asKodaError(problem);
      deps.logger.warn('remote.not_renewed', { code: why.code });
      // Another try comes tomorrow, for as long as the old one is good.
      if (certificate && clock.now() + DAY_MS < certificate.expiresAt) return;
      await close('error');
      step(certificate ? 'cert_expired' : 'failed', why);
      lookLater(why);
    }
  }
  /** The state changes only with the answer: a look every few seconds must not blink in Settings. */
  function lookLater(why: KodaError): void {
    wait.after(why, () =>
      inBackground(deps.logger, 'the look at Tailscale', () =>
        run(async () => {
          if (dead || state !== 'error' || config?.reach !== 'tailscale') return;
          const now = await deps.tailnet?.obstacle();
          if (!now) return reopen();
          if (JSON.stringify(now.messageRef) !== JSON.stringify(error?.messageRef)) {
            error = now;
            deps.changed();
          }
          lookLater(now);
        }),
      ),
    );
  }
  async function reopen(): Promise<void> {
    if (!config) return;
    const again = config;
    await close('rebind');
    step('network');
    // The state says why not.
    await open(again, true).catch(() => undefined);
  }
  async function close(reason: StopReason): Promise<void> {
    cancelDaily?.();
    cancelDaily = undefined;
    const old = front;
    front = undefined;
    relay = undefined;
    if (!old) return;
    if (reason !== 'rebind') deps.stopPairing();
    deps.closeAll();
    try {
      await old.close();
    } catch (problem) {
      deps.logger.warn('remote.close_failed', { code: asKodaError(problem).code });
    }
    if (config) tell(config.reach, reason);
  }
  /** From `starting` to `listening` or `error`. */
  async function open(next: ReachConfig, patient: boolean): Promise<void> {
    if (dead) throw new KodaError('core.shutting_down');
    config = next;
    try {
      checkReach(next);
      if (!deps.secrets.unlocked()) throw new KodaError('vault.locked');
      keys ??= await coreKeys(deps.secrets, deps.random);
      front = await openFront(next, keys, {
        ...deps,
        patient,
        relayChanged(now, why) {
          relay = now;
          // The client goes on trying, and the state follows it (L24 §4.1).
          const moved =
            now === 'error'
              ? step('failed', why)
              : now === 'attached'
                ? step('attached')
                : state === 'error' && step('enable');
          if (!moved) deps.changed();
        },
      });
    } catch (problem) {
      const failure = asKodaError(problem);
      step('failed', failure);
      if (!dead) lookLater(failure);
      throw failure;
    }
    if (dead) {
      await front.close();
      throw new KodaError('core.shutting_down');
    }
    tell(next.reach);
    everyDay();
    if (next.reach !== 'relay' || relay === 'attached') step('attached');
  }

  return {
    /**
     * Listens as `next` says, or throws and stays in `error`. `patient`: nobody waits for it, so a
     * relay that is away is no failure but something that comes later.
     */
    start: (next: ReachConfig, { patient = false } = {}) =>
      run(async () => {
        wait.fresh();
        const moves = state === 'listening';
        if (front) {
          deps.stopPairing();
          await close('rebind');
        }
        step(moves ? 'network' : 'enable');
        await open(next, patient);
      }),
    stop: (reason: 'disabled' | 'shutdown') =>
      run(async () => {
        wait.stop();
        if (state === 'off') return;
        step('disable');
        await close(reason);
        step('closed');
        config = undefined;
        relay = undefined;
        // The keys of a host are other ones when its room is opened again.
        keys = undefined;
      }),
    /** The computer came back to a network. Only a listener that others reach has to move. */
    network: () =>
      run(async () => {
        const current = config;
        // The room and its devices stay. Only the socket to the relay may be of the old network.
        if (current?.reach === 'relay' && front) return front.nudge();
        if (current?.reach === 'tailscale' && state === 'listening') return look();
        if (!current || (state === 'listening' && current.reach !== 'lan')) return;
        if (state !== 'listening' && state !== 'error') return;
        wait.fresh();
        await reopen();
      }).catch(() => undefined),
    /** For a Core that closes without a drain: the sockets end, and nothing is written. */
    abandon(): void {
      dead = true;
      wait.stop();
      cancelDaily?.();
      cancelDaily = undefined;
      const old = front;
      front = undefined;
      void old?.close().catch(() => undefined);
    },
    /** Waits for the changes that were asked for. */
    settled: () => run(() => Promise.resolve()),
    get state() {
      return state;
    },
    get config() {
      return config;
    },
    get error() {
      return error;
    },
    get relay() {
      return relay;
    },
    get front() {
      return front;
    },
    get coreKey() {
      return keys?.publicKey;
    },
  };
}
export type RemoteServer = ReturnType<typeof createServer>;
