import { Buffer } from 'node:buffer';

/** What the kernel reads from `/dev/uinput` (linux/uinput.h, linux/input.h) on 64-bit Linux. */

const EV_SYN = 0;
export const EV_KEY = 1;
export const EV_REL = 2;
export const EV_ABS = 3;
export const ABS_X = 0;
export const ABS_Y = 1;
export const REL_HWHEEL = 6;
export const REL_WHEEL = 8;

/** The axes go from 0 to this over the whole screen. */
export const AXIS_MAX = 65_535;

const EVENT_BYTES = 24;
const NAME_BYTES = 80;
const ABS_COUNT = 64;
/** The name in `libinput list-devices` and in the settings of a desktop. */
export const DEVICE_NAME = 'Koda virtual input';
const BUS_VIRTUAL = 0x06;

export type InputEvent = readonly [type: number, code: number, value: number];

/** The events and the mark that they belong together. The kernel sets the time itself. */
export function eventBytes(events: readonly InputEvent[]): Buffer {
  const all: InputEvent[] = [...events, [EV_SYN, 0, 0]];
  const bytes = Buffer.alloc(all.length * EVENT_BYTES);
  all.forEach(([type, code, value], i) => {
    const at = i * EVENT_BYTES + 16;
    bytes.writeUInt16LE(type, at);
    bytes.writeUInt16LE(code, at + 2);
    bytes.writeInt32LE(value, at + 4);
  });
  return bytes;
}

/** `struct uinput_user_dev`: the name, the id and the range of each axis. */
export function deviceBytes(): Buffer {
  const head = NAME_BYTES + 8 + 4;
  const bytes = Buffer.alloc(head + 4 * ABS_COUNT * 4);
  bytes.write(DEVICE_NAME, 0, NAME_BYTES - 1, 'latin1');
  bytes.writeUInt16LE(BUS_VIRTUAL, NAME_BYTES);
  for (const axis of [ABS_X, ABS_Y]) bytes.writeInt32LE(AXIS_MAX, head + axis * 4);
  return bytes;
}

const UI_DEV_CREATE = 0x5501;
const UI_SET_EVBIT = 0x4004_5564;
const UI_SET_KEYBIT = 0x4004_5565;
const UI_SET_RELBIT = 0x4004_5566;
const UI_SET_ABSBIT = 0x4004_5567;

/** The calls that say what the device can do, and the one that makes it. */
export const setupCalls = (keys: readonly number[]): [request: number, value: number][] => [
  ...[EV_KEY, EV_REL, EV_ABS].map((type): [number, number] => [UI_SET_EVBIT, type]),
  ...keys.map((key): [number, number] => [UI_SET_KEYBIT, key]),
  [UI_SET_RELBIT, REL_WHEEL],
  [UI_SET_RELBIT, REL_HWHEEL],
  [UI_SET_ABSBIT, ABS_X],
  [UI_SET_ABSBIT, ABS_Y],
  [UI_DEV_CREATE, 0],
];
