import type { MainToDriver } from '@koda/contracts/computer-driver';

export type WindowFacts = Omit<Extract<MainToDriver, { type: 'computer.windows' }>, 'type'>;
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One window of Koda, whatever it shows. */
export interface OwnWindow {
  visible(): boolean;
  focused(): boolean;
  /** In the unit of Electron. */
  bounds(): Box;
}

const MAX_WINDOWS = 256;

/**
 * What the driver must not touch (L23 §5.7). A native dialog and the developer tools in a window
 * of their own tell nobody where they are, so while one is open every place is refused (R4544).
 */
export function windowFacts(input: {
  windows: readonly OwnWindow[];
  /** A dialog of the system or developer tools are open. */
  unlocated: boolean;
  /** Every display, in the unit of the driver. */
  displays: readonly Box[];
  /** False on Wayland. */
  located: boolean;
  toDriver(box: Box): Box;
}): WindowFacts {
  const focused = input.unlocated || input.windows.some((w) => w.visible() && w.focused());
  if (!input.located) return { bounds: null, focused };
  const shown = input.windows
    .filter((window) => window.visible())
    .slice(0, MAX_WINDOWS - input.displays.length)
    .map((window) => input.toDriver(window.bounds()));
  return { bounds: [...shown, ...(input.unlocated ? input.displays : [])], focused };
}
