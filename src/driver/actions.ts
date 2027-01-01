import type { DriverPoint, DriverRequest } from '@koda/contracts/computer-driver';
import { readChord } from './chord';
import { DriverRefusal, type Device } from './device';
import type { Journal } from './journal';
import type { OwnWindows } from './own-windows';

/** How far the pointer may be from where it was sent. A system rounds a fraction. */
const NEAR = 2;
/** macOS answers with the old place until the event is through. */
const ARRIVE_TRIES = 10;
const ARRIVE_MS = 10;
const DRAG_STEPS = 12;
const DRAG_STEP_MS = 8;

export interface ActionDeps {
  device: Device;
  journal: Journal;
  windows: OwnWindows;
  platform: string;
  wait(ms: number): Promise<void>;
  /** Lets the messages of main in: a window that took the focus, or a stop. */
  yield(): Promise<void>;
}

type Act = Exclude<DriverRequest, { op: 'open' | 'cursor' | 'releaseAll' | 'activity' }>;

const near = (a: DriverPoint, b: DriverPoint) =>
  Math.abs(a.x - b.x) <= NEAR && Math.abs(a.y - b.y) <= NEAR;

/** Runs one request. `stopped()` is asked before each event: after a release nothing is pressed. */
export function createActions({ device, journal, windows, platform, ...deps }: ActionDeps) {
  type Stopped = () => boolean;
  const held = new Set<'left' | 'right' | 'middle'>();

  function goOn(stopped: Stopped): void {
    if (stopped()) throw new DriverRefusal('computer.driver_failed');
  }

  /** Returns with the pointer there, no window of Koda under it and no stop. */
  async function goTo(point: DriverPoint, stopped: Stopped): Promise<void> {
    windows.checkPoint(point);
    const before = device.position();
    journal.record('other');
    device.move(point);
    let now = device.position();
    for (let i = 0; i < ARRIVE_TRIES && now && !near(now, point); i += 1) {
      await deps.wait(ARRIVE_MS);
      goOn(stopped);
      windows.checkPoint(point);
      now = device.position();
    }
    if (!now || near(now, point)) return;
    // It never moved: Windows drops the input for a window with administrator rights. Somewhere
    // else: the person moves it, and a click would land on what nobody chose.
    const dropped = before !== null && now.x === before.x && now.y === before.y;
    throw new DriverRefusal(
      dropped && platform === 'win32' ? 'computer.target_elevated' : 'computer.driver_failed',
    );
  }

  function button(name: 'left' | 'right' | 'middle', down: boolean): void {
    journal.record('button');
    if (down) held.add(name);
    device.button(name, down);
    if (!down) held.delete(name);
    journal.record('button');
  }

  function letGo(): void {
    for (const name of [...held]) button(name, false);
  }

  async function drag(from: DriverPoint, to: DriverPoint, stopped: Stopped): Promise<void> {
    windows.checkPoint(to);
    await goTo(from, stopped);
    goOn(stopped);
    button('left', true);
    try {
      for (let step = 1; step <= DRAG_STEPS; step += 1) {
        await deps.wait(DRAG_STEP_MS);
        goOn(stopped);
        const part = step / DRAG_STEPS;
        journal.record('other');
        device.dragTo({ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part });
      }
      windows.checkPoint(to);
    } finally {
      // A release has let it go, and the button can be the one of the person by now.
      if (held.has('left') && !stopped()) button('left', false);
    }
  }

  async function type(text: string, delayMs: number, stopped: Stopped): Promise<void> {
    const characters = [...text.replaceAll('\r\n', '\n')];
    device.expect?.(characters.join(''));
    for (const [i, character] of characters.entries()) {
      // The focus can move in the middle of a text, so it is read before each character.
      if (delayMs > 0 && i > 0) await deps.wait(delayMs);
      await deps.yield();
      goOn(stopped);
      windows.checkFocus();
      journal.record('other');
      await device.character(character, stopped);
      goOn(stopped);
      journal.record('other');
    }
  }

  return {
    letGo,
    forget: () => held.clear(),
    async run(request: Act, stopped: Stopped): Promise<void> {
      switch (request.op) {
        case 'move':
          return goTo(request.to, stopped);
        case 'click':
          await goTo(request.at, stopped);
          goOn(stopped);
          journal.record('button');
          device.click(request.button, request.count === 1 ? 1 : request.count === 2 ? 2 : 3);
          journal.record('button');
          return;
        case 'down':
          await goTo(request.at, stopped);
          goOn(stopped);
          return button(request.button, true);
        case 'up':
          try {
            await goTo(request.at, stopped);
          } finally {
            // Also when the place is refused: it goes up where the pointer still is.
            if (!stopped()) button(request.button, false);
          }
          return goOn(stopped);
        case 'drag':
          return drag(request.from, request.to, stopped);
        case 'scroll':
          await goTo(request.at, stopped);
          goOn(stopped);
          journal.record('button');
          return device.scroll(request.dx, request.dy);
        case 'type':
          return type(request.text, request.delayMs, stopped);
        case 'key': {
          const { key, modifiers } = readChord(request.chord);
          windows.checkFocus();
          goOn(stopped);
          journal.record('other');
          device.chord(key, modifiers);
          journal.record('other');
          return;
        }
      }
    },
  };
}
