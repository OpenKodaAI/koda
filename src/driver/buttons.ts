import type { PointerButton } from '@koda/contracts/computer-driver';

/** Numbers of the buttons (linux/input-event-codes.h), for the portal and for `uinput`. */
export const BUTTON_CODES: Readonly<Record<PointerButton, number>> = {
  left: 0x110,
  right: 0x111,
  middle: 0x112,
};

/** The unit of a scroll of the driver (R4540). */
const NOTCH = 120;

/** Whole notches, at least one. */
export const notchesOf = (distance: number): number =>
  distance === 0 ? 0 : Math.sign(distance) * Math.max(1, Math.round(Math.abs(distance) / NOTCH));
