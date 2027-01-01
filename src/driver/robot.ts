import type { DriverPoint, PointerButton } from '@koda/contracts/computer-driver';
import type * as RobotJs from 'robotjs';
import type { Device } from './device';

/** What this driver uses of `robotjs`. */
export type Robot = Pick<
  typeof RobotJs,
  | 'dragMouse'
  | 'getMousePos'
  | 'keyTap'
  | 'keyToggle'
  | 'mouseClick'
  | 'mouseToggle'
  | 'moveMouse'
  | 'scrollMouse'
  | 'setKeyboardDelay'
  | 'setMouseDelay'
  | 'unicodeTap'
>;

/** Pixels of one notch of a wheel. Windows counts them, X11 counts notches. */
const NOTCH = 120;
/** `robotjs` sleeps this long after each event, so that a program sees a press before its end. */
const DELAY_MS = 10;
const BUTTONS = ['left', 'right', 'middle'] as const;
const HELD_KEYS = ['shift', 'right_shift', 'control', 'right_control', 'alt', 'right_alt'] as const;

const notches = (pixels: number) =>
  pixels === 0 ? 0 : Math.sign(pixels) * Math.max(1, Math.round(Math.abs(pixels) / NOTCH));

/** `robotjs` counts up and left as positive on every system. */
function wheel(platform: string, dx: number, dy: number): [x: number, y: number] {
  return platform === 'linux' ? [0 - notches(dx), 0 - notches(dy)] : [0 - dx, 0 - dy];
}

export function robotDevice(
  robot: Robot,
  platform: string,
  /** X11: the text goes over a connection of its own (`x11/typist.ts`). */
  typist?: {
    expect(text: string): void;
    type(character: string, stopped?: () => boolean): Promise<void>;
  },
): Device {
  robot.setMouseDelay(DELAY_MS);
  robot.setKeyboardDelay(DELAY_MS);
  const press = (button: PointerButton, down: boolean) =>
    robot.mouseToggle(down ? 'down' : 'up', button);

  return {
    position: () => robot.getMousePos(),
    move: ({ x, y }: DriverPoint) => robot.moveMouse(Math.round(x), Math.round(y)),
    dragTo: ({ x, y }) => robot.dragMouse(Math.round(x), Math.round(y)),
    button: press,
    click(button, count) {
      // Only macOS wants the number of clicks inside the event, and `robotjs` knows two.
      if (platform === 'darwin') {
        robot.mouseClick(button, false);
        if (count > 1) robot.mouseClick(button, true);
        if (count > 2) robot.mouseClick(button, true);
        return;
      }
      for (let i = 0; i < count; i += 1) {
        press(button, true);
        press(button, false);
      }
    },
    scroll(dx, dy) {
      const [x, y] = wheel(platform, dx, dy);
      robot.scrollMouse(x, y);
    },
    chord(key, modifiers) {
      robot.keyTap(key, [...modifiers]);
    },
    expect: (text) => typist?.expect(text.replace(/[\n\r\t]/g, '')),
    character(character, stopped) {
      if (character === '\n' || character === '\r') return robot.keyTap('enter');
      if (character === '\t') return robot.keyTap('tab');
      if (typist) return typist.type(character, stopped);
      // Windows and macOS take UTF-16 units. A character above them needs two.
      for (let i = 0; i < character.length; i += 1) robot.unicodeTap(character.charCodeAt(i));
    },
    releaseAll() {
      robot.setMouseDelay(0);
      robot.setKeyboardDelay(0);
      try {
        for (const button of BUTTONS) press(button, false);
        for (const key of HELD_KEYS) robot.keyToggle(key, 'up');
        robot.keyToggle('command', 'up');
      } finally {
        robot.setMouseDelay(DELAY_MS);
        robot.setKeyboardDelay(DELAY_MS);
      }
      // The position is an answer of the system, so the events before it are out.
      robot.getMousePos();
    },
  };
}
