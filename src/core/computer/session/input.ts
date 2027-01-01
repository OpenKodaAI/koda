import { TYPE_CHUNK, type DriverPoint } from '@koda/contracts/computer-driver';
import { KodaError } from '../../kernel';
import type { InputDriver } from '../ports';
import { assertActive, orEnd, type LiveSession, type RunningAction } from './live-session';

/** Characters of one `type` call (L23 §5.4). */
export const MAX_TYPED = 2_000;

/** Parts of at most `TYPE_CHUNK` that never cut a character in two. */
export function typedParts(text: string): string[] {
  const parts: string[] = [];
  let part = '';
  for (const character of text) {
    if (part.length + character.length > TYPE_CHUNK) {
      parts.push(part);
      part = '';
    }
    part += character;
  }
  if (part) parts.push(part);
  return parts;
}

/**
 * The driver as an action gets it: no call goes out once the session is not active, and the session
 * learns where the pointer was sent.
 */
export function guardedInput(
  live: LiveSession,
  running: RunningAction,
  driver: InputDriver,
): InputDriver {
  const send = <T>(work: () => Promise<T>, target?: DriverPoint): Promise<T> => {
    try {
      assertActive(live);
      if (live.action !== running) throw new KodaError('computer.ended');
      if (target) running.target = target;
      return orEnd(live, work());
    } catch (error) {
      return Promise.reject(error as Error);
    }
  };
  return {
    backend: driver.backend,
    cursor: () => send(() => driver.cursor()),
    move: (to) => send(() => driver.move(to), to),
    click: (at, button, count) => send(() => driver.click(at, button, count), at),
    down: (at, button) => send(() => driver.down(at, button), at),
    up: (at, button) => send(() => driver.up(at, button), at),
    drag: (from, to) => send(() => driver.drag(from, to), to),
    scroll: (at, dx, dy) => send(() => driver.scroll(at, dx, dy), at),
    type: (text, delayMs) => send(() => driver.type(text, delayMs)),
    key: (chord) => send(() => driver.key(chord)),
    releaseAll: () => send(() => driver.releaseAll()),
    activity: () => send(() => driver.activity()),
  };
}
