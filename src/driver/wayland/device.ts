import type { DriverPoint } from '@koda/contracts/computer-driver';
import { BUTTON_CODES, notchesOf } from '../buttons';
import { DriverRefusal, type Device } from '../device';
import { keysymOf, typedName } from './keysyms';
import type { PortalSession } from './portal';

const VERTICAL = 0;
const HORIZONTAL = 1;

/**
 * The pointer and the keyboard of a portal session. A point is a place on the stream that the
 * person gave, in the unit of that stream.
 */
export function portalDevice({ stream, notify, onClosed }: PortalSession): Device {
  const held = { buttons: new Set<number>(), keys: new Set<number>() };
  /** Events whose answer is not there yet. The bus keeps their order. */
  let sent: Promise<void>[] = [];
  let broken = false;
  onClosed(() => (broken = true));

  function send(member: string, signature: string, ...values: unknown[]): void {
    if (broken) throw new DriverRefusal('computer.driver_failed');
    const event = notify(member, signature, ...values).catch((error: unknown) => {
      // The next event would land on something else than the one before.
      broken = true;
      throw error;
    });
    event.catch(() => undefined);
    sent.push(event);
  }
  async function settled(): Promise<void> {
    const waiting = sent;
    sent = [];
    const results = await Promise.allSettled(waiting);
    if (broken || results.some(({ status }) => status === 'rejected'))
      throw new DriverRefusal('computer.driver_failed');
  }

  const move = ({ x, y }: DriverPoint) => {
    if (!(x >= 0 && y >= 0 && x < stream.width && y < stream.height))
      throw new DriverRefusal('computer.driver_failed');
    send('NotifyPointerMotionAbsolute', 'udd', stream.node, x, y);
  };
  const press = (code: number, down: boolean) => {
    if (down) held.buttons.add(code);
    send('NotifyPointerButton', 'iu', code, down ? 1 : 0);
    if (!down) held.buttons.delete(code);
  };
  const key = (symbol: number, down: boolean) => {
    if (down) held.keys.add(symbol);
    send('NotifyKeyboardKeysym', 'iu', symbol, down ? 1 : 0);
    if (!down) held.keys.delete(symbol);
  };

  return {
    // A Wayland program is not told where the pointer is.
    position: () => null,
    move,
    dragTo: move,
    button: (name, down) => press(BUTTON_CODES[name], down),
    click(name, count) {
      for (let i = 0; i < count; i += 1) {
        press(BUTTON_CODES[name], true);
        press(BUTTON_CODES[name], false);
      }
    },
    scroll(dx, dy) {
      const [x, y] = [notchesOf(dx), notchesOf(dy)];
      if (y !== 0) send('NotifyPointerAxisDiscrete', 'ui', VERTICAL, y);
      if (x !== 0) send('NotifyPointerAxisDiscrete', 'ui', HORIZONTAL, x);
    },
    chord(name, modifiers) {
      const symbols = modifiers.map(keysymOf);
      const symbol = keysymOf(name);
      for (const modifier of symbols) key(modifier, true);
      key(symbol, true);
      key(symbol, false);
      for (const modifier of symbols.reverse()) key(modifier, false);
    },
    async character(character) {
      const symbol = keysymOf(typedName(character));
      key(symbol, true);
      key(symbol, false);
      await settled();
    },
    settled,
    releaseAll() {
      // A session that is closed holds nothing.
      if (broken) return;
      for (const code of [...held.buttons]) press(code, false);
      for (const symbol of [...held.keys]) key(symbol, false);
    },
  };
}
