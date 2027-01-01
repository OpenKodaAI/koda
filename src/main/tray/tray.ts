import type { Activity, BridgeParams, BridgeResult } from '@koda/contracts/host-bridge';
import type { MainStrings } from '../strings';
import type { TrayLook } from './picture';

export type TrayItem =
  | { separator: true }
  | { label: string; /** Absent: the line only says something. */ run?(): void };

export interface TrayView {
  look: TrayLook;
  tooltip: string;
  items: TrayItem[];
}

/** Electron's `Tray`, as far as this folder uses it. */
export interface TraySurface {
  draw(view: TrayView): void;
}

type State = BridgeParams<'tray.setState'>;

export interface TrayHandlers {
  'tray.setState'(params: State): Promise<BridgeResult<'tray.setState'>>;
}

export interface TrayActions {
  /** Brings the window back, at a route or as it was. */
  open(route?: string): void;
  /** Main's own stop first, then the kill switch of the Core (R4453). */
  pause(): void;
  /** Through the quit gate (L01 §5.5). */
  quit(): void;
}

/** A run on a host counts too: somebody works. */
const working = (activity: Activity) => activity.runningRuns + (activity.hostRuns ?? 0);

/** What the tray shows and offers (L01 §5.5, L09 §5.16, L23 §5.7). No state: no Core serves. */
export function trayView(
  strings: MainStrings,
  state: State | undefined,
  actions: TrayActions,
): TrayView {
  const text = (key: string, count?: number) =>
    strings.t(`shell.tray.${key}`, count === undefined ? {} : { count });
  const open = { label: text('open'), run: () => actions.open() };
  const quit = { label: text('quit'), run: () => actions.quit() };
  if (!state) return { look: 'normal', tooltip: 'Koda', items: [open, { separator: true }, quit] };
  const { activity, killSwitchEngaged } = state;
  const controlled = activity.activeComputerUse;
  const status = killSwitchEngaged
    ? text('paused')
    : working(activity) > 0
      ? text('running', working(activity))
      : text('idle');
  const lines = [...(controlled ? [text('controlling')] : []), status];
  return {
    // Whoever is at the mouse comes before what is paused.
    look: controlled ? 'controlling' : killSwitchEngaged ? 'paused' : 'normal',
    tooltip: ['Koda', ...lines].join('\n'),
    items: [
      ...lines.map((label) => ({ label })),
      ...(activity.waitingRuns > 0
        ? [{ label: text('waiting', activity.waitingRuns), run: () => actions.open('/inbox') }]
        : []),
      { separator: true },
      open,
      // It lets go only in the app, where the person sees what goes on again.
      ...(killSwitchEngaged ? [] : [{ label: text('pause'), run: () => actions.pause() }]),
      { separator: true },
      quit,
    ],
  };
}

export type Tray = ReturnType<typeof createTray>;

export function createTray(deps: {
  surface: TraySurface;
  strings: MainStrings;
  actions: TrayActions;
}) {
  let view = trayView(deps.strings, undefined, deps.actions);
  deps.surface.draw(view);
  function draw(state: State | undefined): void {
    view = trayView(deps.strings, state, deps.actions);
    deps.surface.draw(view);
  }
  return {
    handlers: {
      'tray.setState'(state) {
        draw(state);
        return Promise.resolve({ ok: true });
      },
    } satisfies TrayHandlers,
    /** Nobody is there to pause, and nothing works. The next Core says how it is. */
    coreGone(): void {
      draw(undefined);
    },
    view: () => view,
  };
}
