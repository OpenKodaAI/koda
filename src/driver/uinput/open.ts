import { writeSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Opened } from '../driver';
import type { Env } from '../wayland/address';
import { readKeyboard } from '../x11/keyboard';
import type { Keymap } from '../x11/keymap';
import { openLocalDisplay } from '../x11/open';
import { createUinput, type UinputSystem } from './create';
import { uinputDevice } from './device';
import { AXIS_MAX } from './wire';

/** A compositor sees a new device some time after the kernel made it. */
const APPEAR_MS = 500;

/** The X server beside a compositor has its keyboard. It is only read. */
async function layoutOf(env: Env): Promise<Keymap | null> {
  if (!env['DISPLAY']) return null;
  try {
    const display = await openLocalDisplay(env);
    try {
      return await readKeyboard(display);
    } finally {
      display.close();
    }
  } catch {
    return null;
  }
}

/** Opens the device that the person chose with `computer.desktop.uinputOptIn`. */
export async function openUinput(env: Env, system?: UinputSystem): Promise<Opened> {
  const layout = await layoutOf(env);
  const file = await createUinput(system);
  await sleep(APPEAR_MS);
  return {
    device: uinputDevice({ write: (bytes) => void writeSync(file.fd, bytes), layout }),
    stream: { widthPx: AXIS_MAX, heightPx: AXIS_MAX, displayId: '' },
  };
}
