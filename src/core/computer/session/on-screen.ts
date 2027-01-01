import type { Display } from '@koda/contracts/computer-bridge';
import { KodaError } from '../../kernel';
import { sameScreen } from '../desktop/place';
import type { DesktopHost } from '../ports';
import { orEnd, type LiveSession } from './live-session';
import type { Machine } from './machine';
import { screenWindows } from './screen';

/**
 * The screen of a session as main has it now, for a start and for a resume (L23 §5.3). The one it had
 * can be gone, so the main one takes its place. The sign follows it: it is on the screen that the
 * agent controls (L23 §5.7).
 */
export async function takeScreen(
  live: LiveSession,
  known: Display,
  { host, machine, agentName }: { host: DesktopHost; machine: Machine; agentName: string },
): Promise<Display> {
  const { displays } = await orEnd(live, host.call('computer.displays', {}));
  // Another change from here on pauses the session again. A change before the first start stays
  // known: the person said yes to another screen, and looks before the agent goes on (L23 §4.1).
  if (live.desktop) live.screensChanged = false;
  const display =
    displays.find(({ id }) => id === known.id) ??
    displays.find(({ primary }) => primary) ??
    displays[0];
  if (!display) throw new KodaError('computer.unsupported');
  if (live.desktop) live.desktop.display = display;
  if (sameScreen(display, known)) return display;
  machine.save(live, (tx) => machine.rows.display(tx, live.id, display.id));
  await orEnd(live, screenWindows(host).showSign(live, agentName));
  return display;
}
