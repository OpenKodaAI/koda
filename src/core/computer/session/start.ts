import type { Display } from '@koda/contracts/computer-bridge';
import { KodaError } from '../../kernel';
import type { ComputerSessions } from '../ports';
import { newLiveSession, orEnd, type LiveSession } from './live-session';
import type { Machine } from './machine';
import type { Actor } from './act';
import { takeScreen } from './on-screen';
import { createPersonWatch } from './person';
import { createChecks, type Ready } from './checks';
import type { DesktopPlatform, SessionDeps } from './ports';
import { toView, type SessionRow } from './rows';
import { screenWindows } from './screen';
import type { Taints } from './taint';

type Opening = Parameters<ComputerSessions['open']>[0];
type Desktop = NonNullable<LiveSession['desktop']>;

/** Three deaths of the driver in ten minutes switch desktop use off (L23 §6). */
const MAX_LOST = 3;
const LOST_WINDOW_MS = 10 * 60_000;

export interface Starter {
  open(input: Opening): Promise<LiveSession>;
  /** The driver died too often. Koda has to start again. */
  needsRelaunch(): boolean;
  driverLost(): void;
  /** Checks ended without a session. A run that met them waits for the screen (R5202). */
  onFree(listener: () => void): void;
}

/** Checks and builds a session (L23 §5.4, §5.5, §5.7). Everything before the first action. */
export function createStarter(
  deps: SessionDeps,
  machine: Machine,
  taints: Taints,
  actions: Pick<Actor, 'pause'>,
): Starter {
  const { clock, records, settings } = deps;
  /** The computers whose screen is being checked for a session. It has no row yet. */
  const checking = new Set<string | null>();
  let lost: number[] = [];
  let free: () => void = () => undefined;
  const checks = createChecks(deps);

  const alone = (actor: Opening['actor']) => actor.unattended || taints.unattended(actor.runId);

  function limitTime(live: LiveSession, minutes: number) {
    const cancel = clock.setTimer(minutes * 60_000, () => {
      void machine.finish(live, 'limit', 'timeout');
    });
    live.timers.add(cancel);
  }

  function insert(
    { actor, kind, driver }: Opening,
    columns: Partial<Pick<SessionRow, 'profile_id' | 'display_id' | 'input_backend'>>,
    display?: Display,
  ): LiveSession {
    const id = deps.ids.next('cus');
    const asks = alone(actor) || taints.foreign(actor.runId, id);
    const stored = deps.db.write((tx) => {
      machine.rows.insert(tx, {
        id,
        kind,
        driver,
        run_id: actor.runId,
        session_id: actor.sessionId,
        agent_id: actor.agentId,
        profile_id: null,
        display_id: null,
        // The browser of this computer, also for a run that works on a host.
        host_id: kind === 'desktop' ? actor.hostId : null,
        input_backend: null,
        ...columns,
        state: 'starting',
        ask_every_action: asks ? 1 : 0,
        started_at: clock.now(),
      });
      records.log(tx, actor, 'computer.started', 'system', {
        computerSessionId: id,
        kind,
        driver,
        ...(columns.profile_id ? { profileId: columns.profile_id } : {}),
        ...(columns.input_backend ? { backend: columns.input_backend } : {}),
        ...(display
          ? {
              display: {
                id: display.id,
                widthPx: display.widthPx,
                heightPx: display.heightPx,
                scale: display.scale,
              },
            }
          : {}),
      });
      records.publish(
        tx,
        'computer.session_started',
        'system',
        { computerSessionId: id, runId: actor.runId, kind, agentId: actor.agentId },
        actor.runId,
      );
      const row = machine.rows.get(id);
      if (!row) throw new KodaError('core.internal', { detail: 'computer session row' });
      records.show(tx, toView(row), { started: true });
      return row;
    });
    const live = newLiveSession(stored, actor);
    machine.add(live);
    return live;
  }

  async function browser(input: Opening): Promise<LiveSession> {
    const lease = await deps.browser.acquire(input.actor, input.signal);
    const other = machine.of(input.actor.runId, 'browser');
    if (other) return other;
    let live: LiveSession;
    try {
      if (input.signal.aborted) throw new KodaError('rpc.cancelled');
      live = insert(input, { profile_id: lease.profileId });
    } catch (error) {
      // No session will give it back.
      await lease.release();
      throw error;
    }
    live.lease = lease;
    limitTime(live, settings.browserMaxMinutes());
    live.opening = false;
    machine.apply(live, 'ready');
    return live;
  }

  /** What happens at the screen of a host. The one of this computer has listeners of its own. */
  function follow(live: LiveSession, { host }: DesktopPlatform) {
    const offs = [
      host.onDriverLost(() => void machine.finish(live, 'error', 'failed')),
      host.onDisplaysChanged(() => actions.pause(live, 'display_changed')),
      host.onStopped?.(() => void machine.finish(live, 'stop', 'stopped_by_user')),
    ];
    for (const off of offs) if (off) live.timers.add(off);
  }

  async function connect(live: LiveSession, platform: DesktopPlatform, display: Display) {
    const { host } = platform;
    const driver = await host.driver(platform.backend(), display);
    const watch = {
      scale: () => desktop.display.scale,
      onPerson: () => actions.pause(live, 'user_input'),
    };
    const desktop: Desktop = {
      display,
      driver,
      person:
        platform.person?.(watch) ??
        createPersonWatch({
          ...{ ...watch, clock, driver, platform: platform.platform },
          idleSeconds: async () => (await host.call('os.idleTime', {})).seconds,
        }),
    };
    live.desktop = desktop;
    if (live.stop.signal.aborted) {
      // It ended while the driver started, so the end did not know it.
      desktop.person.stop();
      await driver.releaseAll();
      return;
    }
    await desktop.person.reset();
  }

  async function desktop(input: Opening): Promise<LiveSession> {
    const { actor, signal } = input;
    if (alone(actor)) throw new KodaError('computer.unattended_denied');
    const { hostId } = actor;
    const busy = hostId === null ? machine.rows.desktop() : machine.rows.screenOf(hostId);
    if (checking.has(hostId) || busy) throw new KodaError('computer.busy');
    checking.add(hostId);
    let live: LiveSession | undefined;
    let ready: Ready;
    try {
      if (hostId === null && needsRelaunch()) throw new KodaError('computer.disabled');
      ready = await checks.run(actor);
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      // The permissions take a moment, and desktop use can be off by now.
      checks.allowed(ready.platform);
      const columns = { display_id: ready.display.id, input_backend: ready.platform.backend() };
      live = insert(input, columns, ready.display);
    } finally {
      checking.delete(hostId);
      if (!live) free();
    }
    live.platform = ready.platform;
    if (ready.platform !== deps.desktop) follow(live, ready.platform);
    return begin(live, ready, signal);
  }

  /** The sign, the question and the driver of a session that has its row. */
  async function begin(
    live: LiveSession,
    { platform, display }: Ready,
    signal: AbortSignal,
  ): Promise<LiveSession> {
    const { actor } = live;
    const agentName = deps.agentName(actor.agentId);
    const cancelled = () => void machine.finish(live, 'run_ended', 'run_ended');
    signal.addEventListener('abort', cancelled, { once: true });
    try {
      limitTime(live, settings.desktopMaxMinutes());
      // Nobody controls the screen without the sign that says so.
      await orEnd(live, screenWindows(platform.host).showSign(live, agentName));
      machine.apply(live, 'needs_approval');
      const answer = await orEnd(
        live,
        deps.approval.ask({
          actor,
          computerSessionId: live.id,
          asksEveryAction: live.row.ask_every_action === 1,
          signal: live.stop.signal,
        }),
      );
      if (answer !== 'allowed') {
        // Denied at its start, a session never becomes active (R4530).
        const expired = answer === 'expired';
        await machine.finish(
          live,
          expired ? 'limit' : 'denied',
          expired ? 'timeout' : 'stopped_by_user',
        );
        throw expired
          ? new KodaError('computer.ended', { params: { reason: 'timeout' } })
          : new KodaError('guardrail.denied', { params: { reason: 'user_denied' } });
      }
      // The person can take minutes, and dock the laptop meanwhile.
      const now = await takeScreen(live, display, { host: platform.host, machine, agentName });
      machine.apply(live, 'approved');
      await orEnd(live, connect(live, platform, now));
      return live;
    } catch (error) {
      await machine.finish(live, 'error', 'failed');
      throw error;
    } finally {
      live.opening = false;
      signal.removeEventListener('abort', cancelled);
    }
  }

  function needsRelaunch(): boolean {
    return lost.length >= MAX_LOST;
  }

  /** One start for each run and kind, also when two calls of a step come together. */
  const starts = new Map<string, Promise<LiveSession>>();

  return {
    needsRelaunch,
    onFree: (listener) => void (free = listener),
    driverLost() {
      if (needsRelaunch()) return;
      const now = clock.monotonic();
      lost = [...lost.filter((at) => now - at < LOST_WINDOW_MS), now];
    },
    open(input) {
      const { actor, kind } = input;
      const key = `${kind}:${actor.runId}`;
      const known = starts.get(key);
      if (known) return known;
      const live = machine.of(actor.runId, kind);
      if (live) return Promise.resolve(live);
      const start = (kind === 'browser' ? browser(input) : desktop(input)).finally(() =>
        starts.delete(key),
      );
      starts.set(key, start);
      return start;
    },
  };
}
