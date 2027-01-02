import type { Box } from '../computer/own-windows';
import type { MainClock } from '../crash-history';

/** What the addon sees of System Settings. */
export interface SettingsSeen {
  /** It has a window, also one that is hidden or on another desktop. */
  open: boolean;
  /** Its window on the screen, in the unit of Electron. */
  box: Box | null;
}

const LOOK_MS = 100;
/** A change of page takes the window out of the list for a moment (PermissionFlow counts 12 × 33 ms). */
const MISSES = { hidden: 4, closed: 12 } as const;

/**
 * Looks at the window of System Settings until the returned function is called. `told` hears each
 * change. "Closed" comes only for a window that was there, so a slow start of the settings ends
 * nothing. `read` answers undefined where nobody can look, and then nothing is told.
 */
export function watchSettings(
  deps: { clock: MainClock; read(): SettingsSeen | undefined },
  told: (now: SettingsSeen) => void,
): () => void {
  let last: SettingsSeen | undefined;
  let hidden = 0;
  let closed = 0;
  let cancel: () => void = () => undefined;
  let over = false;

  const tell = (now: SettingsSeen) => {
    const same =
      last?.open === now.open &&
      last.box?.x === now.box?.x &&
      last.box?.y === now.box?.y &&
      last.box?.width === now.box?.width &&
      last.box?.height === now.box?.height;
    last = now;
    if (!same) told(now);
  };
  const look = () => {
    const now = deps.read();
    if (!now) return;
    closed = now.open ? 0 : closed + 1;
    hidden = now.box ? 0 : hidden + 1;
    if (now.box) tell(now);
    else if (last?.open && closed >= MISSES.closed) tell({ open: false, box: null });
    else if (last?.open && now.open && hidden >= MISSES.hidden) tell({ open: true, box: null });
    if (!over) cancel = deps.clock.setTimer(LOOK_MS, look);
  };
  cancel = deps.clock.setTimer(0, look);
  return () => {
    over = true;
    cancel();
  };
}
