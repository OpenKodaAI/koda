import type { DriverOpenedSchema, DriverPoint } from '@koda/contracts/computer-driver';
import type { Display } from '@koda/contracts/computer-bridge';
import type * as z from 'zod';
import type { InputDriver } from '../ports';

/** The space of a device that does not count the pixels of the screens (L23 §5.4). */
export type Stream = NonNullable<z.infer<typeof DriverOpenedSchema>['stream']>;

export const sameScreen = (a: Display, b: Display): boolean =>
  a.id === b.id &&
  a.x === b.x &&
  a.y === b.y &&
  a.widthPx === b.widthPx &&
  a.heightPx === b.heightPx &&
  a.scale === b.scale;

/** The size of a stream is a whole number, so a screen of 1.25 loses a part of a unit. */
const ROUNDING = 1;
const close = (a: number, b: number) => Math.abs(a - b) <= ROUNDING;

function sameSize(stream: Stream, { widthPx, heightPx, scale }: Display): boolean {
  const is = (unit: number) =>
    close(stream.widthPx, widthPx / unit) && close(stream.heightPx, heightPx / unit);
  return is(1) || is(scale);
}

function samePlace([x, y]: readonly [number, number], display: Display): boolean {
  const is = (unit: number) => close(x, display.x / unit) && close(y, display.y / unit);
  return is(1) || is(display.scale);
}

function placeOf({ displayId }: Stream): [number, number] | null {
  const parts = /^(-?\d+),(-?\d+)$/.exec(displayId);
  return parts ? [Number(parts[1]), Number(parts[2])] : null;
}

/**
 * Whether the person gave the portal this screen. The portal names no screen that Electron knows,
 * only a size and a place, so a screen that fits as well as another one is not taken.
 */
export function isStreamOf(stream: Stream, display: Display, all: readonly Display[]): boolean {
  if (!sameSize(stream, display)) return false;
  if (all.filter((other) => sameSize(stream, other)).length <= 1) return true;
  // With screens of several scales the corners of the portal and of Electron differ, so the place
  // only decides between screens of one size.
  const place = placeOf(stream);
  return place !== null && samePlace(place, display);
}

/** Points on the screen of the session, in pixels, as points on the stream. */
export function onStream(driver: InputDriver, stream: Stream, display: Display): InputDriver {
  const axis = (value: number, from: number, pixels: number, size: number) =>
    ((value - from) * size) / pixels;
  const at = ({ x, y }: DriverPoint): DriverPoint => ({
    x: axis(x, display.x, display.widthPx, stream.widthPx),
    y: axis(y, display.y, display.heightPx, stream.heightPx),
  });
  return {
    ...driver,
    move: (to) => driver.move(at(to)),
    click: (point, button, count) => driver.click(at(point), button, count),
    down: (point, button) => driver.down(at(point), button),
    up: (point, button) => driver.up(at(point), button),
    drag: (from, to) => driver.drag(at(from), at(to)),
    scroll: (point, dx, dy) => driver.scroll(at(point), dx, dy),
  };
}
