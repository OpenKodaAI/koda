import type { GuideAct, GuideView } from '@koda/contracts/desktop-ipc';
import type { OsPermission } from '@koda/contracts/views/permissions';
import type { Box } from '../computer/own-windows';
import type { MainClock } from '../crash-history';
import type { Bundle } from './bundle';
import { paneOf, type Pane } from './panes';
import { placeGuide } from './placement';
import { watchSettings, type SettingsSeen } from './settings-window';
import { viewOf, type Look, type Scene } from './view';

/** The small window. It shows nothing before `reveal`, and never takes the focus. */
export interface GuideWindow {
  show(view: GuideView): void;
  place(box: Box): void;
  /** In its place, after the person put it there. */
  resize(height: number): void;
  reveal(): void;
  hide(): void;
  drag(path: string): void;
  close(): void;
}

export interface GuideEvents {
  act(act: GuideAct): void;
  height(px: number): void;
  /** The person moved it. */
  moved(): void;
  /** It ended without `close`. */
  gone(): void;
}

export interface GuideDeps {
  clock: MainClock;
  /** `process.getSystemVersion()`. */
  version: string;
  bundleId: string;
  bundle(): Bundle;
  /** A data URL. */
  icon(): Promise<string>;
  look(): Pick<Look, 'locale' | 'theme' | 'still'>;
  /** Whether `given` can know. Otherwise the person says when it is done. */
  watched(kind: OsPermission): boolean;
  given(kind: OsPermission): Promise<boolean>;
  /** It is there, and this Koda was started before. */
  needsRestart(kind: OsPermission): boolean;
  /** Brings Koda into the list of apps that asked, without a window of macOS. */
  register(kind: OsPermission): void;
  openUrl(url: string): Promise<void>;
  /** Undefined where nobody can look at other windows. */
  settings(): SettingsSeen | undefined;
  areas(): Box[];
  fallback(): Box;
  window(events: GuideEvents): GuideWindow;
  finder(path: string): void;
  focusKoda(): void;
  /** A permission came. */
  changed(): void;
  restart(): void;
  move(): void;
}

export interface Step {
  kind: OsPermission;
  /** macOS says yes and the self-test says no, so only a new grant counts. */
  stale: boolean;
}

interface Run {
  steps: readonly Step[];
  at: number;
  scene: Scene;
  icon: string;
  bundle: Bundle;
  still: boolean;
  window: GuideWindow;
  box: Box | null;
  height: number;
  /** There is a place for it, or nobody can say one. */
  ready: boolean;
  moved: boolean;
  /** A stale grant went away in this step. */
  cleared: boolean;
  anything: boolean;
  restart: boolean;
  cancels: Set<() => void>;
}

/** Each look at the screen starts a process (`sources.ts`). */
const lookAgainMs = (kind: OsPermission) => (kind === 'screen' ? 2_000 : 700);
/** How long the settings may take to open before the guide stands at the edge of the screen. */
const NO_WINDOW_MS = 1_500;
const CELEBRATE_MS = 1_600;

/**
 * The guide beside System Settings (`docs/spec/16-permissions.md`): one step for each permission
 * that is missing. It watches macOS, goes on by itself, and ends with the settings or the person.
 */
export function createGuide(deps: GuideDeps) {
  let run: Run | undefined;

  function render(mine: Run): void {
    const placed = placeGuide({
      settings: mine.box,
      areas: deps.areas(),
      fallback: deps.fallback(),
      height: mine.height,
    });
    const look = deps.look();
    mine.window.show(
      viewOf(mine.scene, {
        ...look,
        still: look.still || mine.still,
        side: placed.side,
        bundle: mine.bundle,
        icon: mine.icon,
      }),
    );
    if (!mine.ready || mine.height === 0) return;
    if (mine.moved) mine.window.resize(placed.box.height);
    else mine.window.place(placed.box);
    mine.window.reveal();
  }

  function rest(mine: Run): void {
    for (const cancel of mine.cancels) cancel();
    mine.cancels.clear();
  }

  function later(mine: Run, ms: number, what: () => void): void {
    const cancel = deps.clock.setTimer(ms, () => {
      mine.cancels.delete(cancel);
      if (run === mine) what();
    });
    mine.cancels.add(cancel);
  }

  function close(mine = run): void {
    if (!mine || run !== mine) return;
    run = undefined;
    rest(mine);
    mine.window.close();
  }

  function finish(mine: Run): void {
    rest(mine);
    if (mine.anything) deps.focusKoda();
    if (!mine.restart) return close(mine);
    mine.scene = { phase: 'restart' };
    mine.ready = true;
    render(mine);
  }

  async function next(mine: Run): Promise<void> {
    rest(mine);
    for (let at = mine.at + 1; at < mine.steps.length; at++) {
      const step = mine.steps[at];
      if (!step || (!step.stale && (await deps.given(step.kind)))) continue;
      if (run === mine) await ask(mine, at, step);
      return;
    }
    if (run === mine) finish(mine);
  }

  function given(mine: Run, kind: OsPermission): void {
    rest(mine);
    mine.anything = true;
    mine.restart ||= deps.needsRestart(kind);
    deps.changed();
    mine.scene = { phase: 'given', kind, at: mine.at + 1, of: mine.steps.length };
    render(mine);
    later(mine, CELEBRATE_MS, () => void next(mine));
  }

  /** True once it is there. A stale grant has to go first. */
  async function done(mine: Run, { kind, stale }: Step): Promise<boolean> {
    const now = await deps.given(kind).catch(() => false);
    if (!now) mine.cleared = true;
    return now && (!stale || mine.cleared);
  }

  function watch(mine: Run, step: Step): void {
    const scene = mine.scene;
    const here = () => run === mine && mine.scene === scene;
    const look = async () => {
      const there = await done(mine, step);
      if (!here()) return;
      if (there) given(mine, step.kind);
      else later(mine, lookAgainMs(step.kind), () => void look());
    };
    void look();
    mine.cancels.add(
      watchSettings({ clock: deps.clock, read: deps.settings }, (now) => {
        if (!here()) return;
        if (now.box) {
          mine.box = now.box;
          mine.ready = true;
          render(mine);
        } else if (now.open) mine.window.hide();
        else
          void done(mine, step).then((there) => {
            if (!here()) return;
            if (there) given(mine, step.kind);
            else close(mine);
          });
      }),
    );
    later(mine, NO_WINDOW_MS, () => {
      if (mine.ready) return;
      mine.ready = true;
      render(mine);
    });
  }

  async function ask(mine: Run, at: number, step: Step): Promise<boolean> {
    const pane = paneOf(step.kind, deps.version, deps.bundleId);
    mine.at = at;
    mine.moved = false;
    mine.cleared = false;
    mine.scene = {
      phase: 'ask',
      kind: step.kind,
      pane,
      stale: step.stale,
      watched: deps.watched(step.kind) && !step.stale,
      at: at + 1,
      of: mine.steps.length,
    };
    if (pane.way === 'add') deps.register(step.kind);
    const opened = await open(pane);
    if (run !== mine) return opened;
    if (!opened) {
      close(mine);
      return false;
    }
    render(mine);
    watch(mine, step);
    return true;
  }

  async function open(pane: Pane): Promise<boolean> {
    for (const url of pane.urls) {
      const opened = await deps.openUrl(url).then(
        () => true,
        () => false,
      );
      if (opened) return true;
    }
    return false;
  }

  function act(mine: Run, what: GuideAct): void {
    const { scene } = mine;
    if (what === 'close') return close(mine);
    if (scene.phase === 'restart' && what === 'restart') {
      close(mine);
      return deps.restart();
    }
    if (scene.phase === 'move' && what === 'move') {
      close(mine);
      return deps.move();
    }
    if (scene.phase !== 'ask') return;
    const takesApp = scene.pane.way !== 'switch';
    if (what === 'drag' && takesApp) mine.window.drag(mine.bundle.path);
    if (what === 'finder' && takesApp) deps.finder(mine.bundle.path);
    if (what === 'settings') void open(scene.pane);
    if (what === 'skip') void next(mine);
    if (what === 'done' && !scene.watched) {
      // Nobody could check it, so nothing is celebrated.
      mine.anything = true;
      mine.restart ||= scene.kind === 'screen';
      deps.changed();
      void next(mine);
    }
  }

  async function begin(
    steps: readonly Step[],
    still: boolean,
    first: Scene | undefined,
  ): Promise<boolean> {
    close();
    const bundle = deps.bundle();
    const icon = await deps.icon().catch(() => '');
    close();
    const mine: Run = {
      ...{ steps, still, at: 0, icon, bundle, box: null, height: 0, moved: false, cleared: false },
      ...{ ready: false, anything: false, restart: false, cancels: new Set<() => void>() },
      scene: first ?? { phase: 'restart' },
      window: deps.window({
        act: (what) => void (run === mine && act(mine, what)),
        height(px) {
          if (run !== mine || px === mine.height) return;
          mine.height = px;
          render(mine);
        },
        moved: () => void (run === mine && (mine.moved = true)),
        gone() {
          if (run !== mine) return;
          run = undefined;
          rest(mine);
        },
      }),
    };
    run = mine;
    const [step] = steps;
    if (!first && step) return ask(mine, 0, step);
    mine.ready = true;
    render(mine);
    return true;
  }

  return {
    /** False when the settings did not open. The steps are those that are missing. */
    start(steps: readonly Step[], still = false): Promise<boolean> {
      const { place } = deps.bundle();
      const takesApp = steps.some(
        ({ kind }) => paneOf(kind, deps.version, deps.bundleId).way !== 'switch',
      );
      const wrong = place === 'image' || place === 'copy';
      return begin(steps, still, takesApp && wrong ? { phase: 'move', place } : undefined);
    },
    close: () => close(),
    get open(): boolean {
      return run !== undefined;
    },
  };
}
