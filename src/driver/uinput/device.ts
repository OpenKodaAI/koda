import type { Buffer } from 'node:buffer';
import type { DriverPoint } from '@koda/contracts/computer-driver';
import { BUTTON_CODES, notchesOf } from '../buttons';
import { DriverRefusal, type Device } from '../device';
import { typedName } from '../wayland/keysyms';
import type { Keymap } from '../x11/keymap';
import { keyOf, SHIFT } from './keys';
import {
  ABS_X,
  ABS_Y,
  AXIS_MAX,
  EV_ABS,
  EV_KEY,
  EV_REL,
  eventBytes,
  REL_HWHEEL,
  REL_WHEEL,
  type InputEvent,
} from './wire';

/**
 * A mouse and a keyboard of the kernel (L23 §5.4). Every program gets their input, also a prompt
 * for a password. A point goes from 0 to `AXIS_MAX` over the screen.
 */
export function uinputDevice(deps: {
  write(bytes: Buffer): void;
  /** The layout of the person. Null: nobody says which it is. */
  layout: Keymap | null;
}): Device {
  const held = new Set<number>();
  const emit = (...events: InputEvent[]) => deps.write(eventBytes(events));
  const key = (code: number, down: boolean) => {
    if (down) held.add(code);
    emit([EV_KEY, code, down ? 1 : 0]);
    if (!down) held.delete(code);
  };
  const move = ({ x, y }: DriverPoint) => {
    if (!(x >= 0 && y >= 0 && x <= AXIS_MAX && y <= AXIS_MAX))
      throw new DriverRefusal('computer.driver_failed');
    emit([EV_ABS, ABS_X, Math.round(x)], [EV_ABS, ABS_Y, Math.round(y)]);
  };
  function tap(name: string, modifiers: readonly string[]): void {
    // All of them are known before the first goes down.
    const { code, shift } = keyOf(name, deps.layout);
    const codes = [
      ...new Set([...modifiers.map((m) => keyOf(m, null).code), ...(shift ? [SHIFT] : [])]),
    ];
    for (const modifier of codes) key(modifier, true);
    key(code, true);
    key(code, false);
    for (const modifier of codes.reverse()) key(modifier, false);
  }

  return {
    // The kernel does not know where the compositor put the pointer.
    position: () => null,
    move,
    dragTo: move,
    button: (name, down) => key(BUTTON_CODES[name], down),
    click(name, count) {
      for (let i = 0; i < count; i += 1) {
        key(BUTTON_CODES[name], true);
        key(BUTTON_CODES[name], false);
      }
    },
    scroll(dx, dy) {
      const [x, y] = [notchesOf(dx), notchesOf(dy)];
      // The kernel counts up as positive, and right as positive.
      if (y !== 0) emit([EV_REL, REL_WHEEL, 0 - y]);
      if (x !== 0) emit([EV_REL, REL_HWHEEL, x]);
    },
    chord: tap,
    character: (character) => tap(typedName(character), []),
    releaseAll() {
      for (const code of [...held]) key(code, false);
    },
  };
}
