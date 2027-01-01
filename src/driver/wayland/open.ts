import type { Opened } from '../driver';
import type { Env } from './address';
import { connectBus } from './bus';
import { portalDevice } from './device';
import { findPortal, openSession } from './portal';

/** Whether this desktop has a portal that gives the pointer and the keyboard. Asks nobody. */
export async function hasPortal(env: Env): Promise<boolean> {
  const bus = await connectBus(env);
  try {
    await findPortal(bus);
    return true;
  } finally {
    bus.close();
  }
}

/** Opens the portal, which can ask the person. Null: they said no. */
export async function openPortal(
  env: Env,
  deps: { restoreToken: string | undefined; random(): string; onLost(): void },
): Promise<Opened | null> {
  const bus = await connectBus(env);
  try {
    const session = await openSession(bus, deps);
    if (!session) {
      bus.close();
      return null;
    }
    session.onClosed(deps.onLost);
    const { position, width, height } = session.stream;
    return {
      device: portalDevice(session),
      ...(session.restoreToken ? { restoreToken: session.restoreToken } : {}),
      stream: {
        widthPx: width,
        heightPx: height,
        // The portal does not know the ids of Electron. The Core finds the screen by its place.
        displayId: position ? `${position.x},${position.y}` : '',
      },
    };
  } catch (error) {
    bus.close();
    throw error;
  }
}
