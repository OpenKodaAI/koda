import type { DriverPoint } from '@koda/contracts/computer-driver';
import type { ComputerActionClass, ComputerPause } from '@koda/contracts/views/computer';
import { KodaError, isKodaError } from '../../kernel';
import { sameScreen } from '../desktop/place';
import { pictureSize, toDriver, toModel, toPixel } from '../frames/scale';
import type { ActionStep, ComputerAction, ComputerSessions } from '../ports';
import { guardedInput, MAX_TYPED, typedParts } from './input';
import { assertActive, orEnd, until, type LiveSession, type RunningAction } from './live-session';
import type { Machine } from './machine';
import { pauseOf } from './pause';
import type { Pictures } from './pictures';
import type { SessionDeps } from './ports';
import { screenWindows } from './screen';
import type { Taints } from './taint';

/** Fixed for a browser (L23 §5.7). */
export const BROWSER_MAX_ACTIONS = 1_000;
const MAX_MISSED = 3;

export interface Actor {
  act: ComputerSessions['act'];
  /** Pauses the session and tells the person. */
  pause(live: LiveSession, cause: ComputerPause): void;
}

/**
 * One action (L23 §5.3, §5.5, §5.7), in this order: state, limits, taint, the person, the picture
 * before, the work, the picture after, the event with the counters. Nothing of it runs twice, and
 * two actions of a session never overlap.
 */
export function createActions(
  deps: SessionDeps,
  machine: Machine,
  taints: Taints,
  pictures: Pictures,
): Actor {
  const { clock, runs, settings } = deps;

  const maxActions = (live: LiveSession) =>
    live.kind === 'browser' ? BROWSER_MAX_ACTIONS : settings.desktopMaxActions();

  const pause = (live: LiveSession, cause: ComputerPause) =>
    void machine.apply(live, cause, pauseOf(deps.records, live, cause));

  /**
   * The first call that meets a pause waits with its run until the person decides (R4531). It still
   * fails with `computer.paused`: the screen is not the one that the model saw.
   */
  async function resumed(live: LiveSession): Promise<never> {
    const error = new KodaError('computer.paused');
    if (live.waitsForResume) throw error;
    live.waitsForResume = true;
    try {
      runs.setWaiting(live.actor.runId, 'input');
      await until(live, () => live.row.state !== 'paused');
    } finally {
      live.waitsForResume = false;
      runs.setWaiting(live.actor.runId, null);
    }
    throw error;
  }

  async function assertLimits(live: LiveSession) {
    if (live.row.action_count < maxActions(live)) return;
    await machine.finish(live, 'limit', 'action_limit');
    assertActive(live);
  }

  function stepOf(live: LiveSession, running: RunningAction): ActionStep {
    const { desktop } = live;
    const { runId } = live.actor;
    const onScreen = () => {
      if (!desktop) throw new KodaError('computer.unsupported');
      return desktop;
    };
    const platform = live.platform?.platform ?? '';
    const input = desktop && guardedInput(live, running, desktop.driver);
    /** An action that ended keeps no way to the screen, whatever its code still does. */
    const own = () => {
      assertActive(live);
      if (live.action !== running) throw new KodaError('computer.ended');
    };
    const step: ActionStep = {
      signal: live.stop.signal,
      async checkpoint() {
        own();
        if (desktop && (await orEnd(live, desktop.person.interrupted()))) assertActive(live);
        assertActive(live);
      },
      async picture(options = {}) {
        own();
        const taken = await pictures.take(live, options.region);
        if (!taken) throw new KodaError('browser.page_failed', { params: { reason: 'aborted' } });
        running.after = taken.blobId;
        const { bytes, mime, widthPx, heightPx } = taken;
        return { bytes, mime, widthPx, heightPx };
      },
      point(at): DriverPoint {
        const { display } = onScreen();
        const { limits } = deps.pictureFor(runId);
        const size = pictureSize(display.widthPx, display.heightPx, limits);
        try {
          const point = toDriver(toPixel(at, size, display), display, platform);
          live.missed = 0;
          return point;
        } catch (error) {
          live.missed += 1;
          throw error;
        }
      },
      async cursor() {
        const { display } = onScreen();
        const at = await step.input.cursor();
        const { limits } = deps.pictureFor(runId);
        const size = pictureSize(display.widthPx, display.heightPx, limits);
        return at && toModel(at, size, display, platform);
      },
      async type(text) {
        onScreen();
        if (text.length > MAX_TYPED)
          throw new KodaError('rpc.invalid_input', { detail: 'invalid: text (too long)' });
        for (const [index, part] of typedParts(text).entries()) {
          if (index > 0) await step.checkpoint();
          await input?.type(part, settings.typeDelayMs());
        }
      },
      get input() {
        onScreen();
        if (!input) throw new KodaError('computer.unsupported');
        return input;
      },
    };
    return step;
  }

  /** The screen of the session is there and is the one that its places are counted for. */
  async function onItsScreen({ desktop }: LiveSession): Promise<boolean> {
    if (!desktop || !deps.desktop) return true;
    const { displays } = await deps.desktop.host.call('computer.displays', {});
    return displays.some((now) => sameScreen(now, desktop.display));
  }

  /** The state, the limits, the taint, the person and the screen. Leaves an active session. */
  async function admit(live: LiveSession, action: ComputerAction<unknown>) {
    // An answer of the run is open: the call was decided, but the person looks at the card.
    await until(
      live,
      () => live.row.state !== 'awaiting_approval' && live.row.state !== 'starting',
    );
    if (live.row.state === 'paused') await resumed(live);
    assertActive(live);
    await assertLimits(live);
    taints.read(live);
    if (live.kind === 'browser') {
      live.lease = await orEnd(live, deps.browser.acquire(live.actor, live.stop.signal));
    }
    if (live.desktop) {
      const { person } = live.desktop;
      await orEnd(live, person.touched(action.class === 'pointer', live.stop.signal));
      if (live.row.state === 'active' && !(await orEnd(live, onItsScreen(live))))
        pause(live, 'display_changed');
      if ((live.row.state as string) === 'paused') await resumed(live);
    }
    assertActive(live);
  }

  async function work<T>(
    live: LiveSession,
    running: RunningAction,
    action: ComputerAction<T>,
  ): Promise<T> {
    if (action.class !== 'observe') {
      const before = await pictures.take(live);
      if (before) running.before = before.blobId;
    }
    if (live.desktop && (await orEnd(live, live.desktop.person.interrupted()))) assertActive(live);
    assertActive(live);
    running.began = true;
    return orEnd(live, action.run(stepOf(live, running)));
  }

  /** The new baseline and the picture after. A failure changes nothing. */
  async function look(live: LiveSession, action: ComputerAction<unknown>) {
    const { action: running, desktop } = live;
    if (!running?.began || live.row.state !== 'active') return;
    try {
      if (desktop) await orEnd(live, desktop.person.acted(running.target));
      if (!running.after) {
        const after = await pictures.take(live);
        if (after) running.after = after.blobId;
      }
    } catch (error) {
      deps.logger.warn('computer.picture_missing', {
        computerSessionId: live.id,
        action: action.name,
        code: isKodaError(error) ? error.code : 'core.internal',
      });
    }
  }

  function store(live: LiveSession, code?: string) {
    if (!live.action || live.row.state === 'ended') return;
    // A pause can come while the action ends. Its event is written all the same.
    const write = (tx: Parameters<Machine['record']>[0]) =>
      machine.record(tx, live, code ? 'error' : 'ok', code);
    if (!machine.apply(live, 'action', { write })) machine.save(live, write);
    deps.frames.thin(live.id);
  }

  /** The sign says what runs. An action does not wait for it. */
  function tell(live: LiveSession, action: ComputerActionClass | null): void {
    if (!live.platform || live.row.state === 'ended') return;
    const name = deps.agentName(live.actor.agentId);
    void screenWindows(live.platform.host)
      .showAction(live, name, action)
      .catch(() => undefined);
  }

  async function once<T>(live: LiveSession, action: ComputerAction<T>): Promise<T> {
    await admit(live, action);
    const running: RunningAction = {
      class: action.class,
      name: action.name,
      params: action.params,
      stepId: action.stepId,
      startedAt: clock.monotonic(),
      began: false,
      target: null,
    };
    live.action = running;
    tell(live, action.class);
    let failure: unknown;
    let result: T | undefined;
    try {
      result = await work(live, running, action);
    } catch (error) {
      failure = error ?? new KodaError('core.internal');
    }
    await look(live, action);
    store(live, failure === undefined ? undefined : codeOf(failure));
    delete live.action;
    tell(live, null);
    // What the model reads next comes from the screen or from a page.
    if (running.began) runs.markSeen(live.actor.runId, live.id);
    if (live.missed >= MAX_MISSED) await machine.finish(live, 'error', 'failed');
    else await assertLimits(live).catch(() => undefined);
    if (failure !== undefined) {
      if ((live.row.state as string) === 'paused') await resumed(live);
      throw failure;
    }
    return result as T;
  }

  return {
    pause,
    async act(id, action) {
      const live = machine.need(id);
      const turn = live.tail;
      let done: () => void = () => undefined;
      live.tail = new Promise((resolve) => (done = resolve));
      try {
        await orEnd(live, turn);
        return await once(live, action);
      } finally {
        // The next one waits for the turn of this one, also when this one gave up.
        void turn.then(done);
      }
    },
  };
}

const codeOf = (error: unknown) => (isKodaError(error) ? error.code : 'core.internal');
