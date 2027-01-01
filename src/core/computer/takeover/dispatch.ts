import type { CDPSession } from 'playwright-core';
import type { TakeoverInput } from '@koda/contracts/entities/computer';
import { keyCode, modifierBits } from './keys';

/** The size of the picture and of the page that it shows. */
export interface ViewSize {
  widthPx: number;
  heightPx: number;
  pageWidth: number;
  pageHeight: number;
}

const BUTTONS = { none: 0, left: 1, right: 2, middle: 4 } as const;

/** One input of the person, as an event of the browser (L23 §5.8). */
export async function dispatch(
  cdp: Pick<CDPSession, 'send'>,
  size: ViewSize,
  input: Exclude<TakeoverInput, { kind: 'dialog' }>,
): Promise<void> {
  if (input.kind === 'text') {
    await cdp.send('Input.insertText', { text: input.text });
    return;
  }
  const modifiers = modifierBits(input.modifiers);
  if (input.kind === 'key') {
    const { key, code, type } = input;
    // Enter writes a line end, which a browser leaves out of `key`.
    const text = input.text ?? (key === 'Enter' ? '\r' : undefined);
    const writes = type === 'down' && text !== undefined && (modifiers & ~8) === 0;
    await cdp.send('Input.dispatchKeyEvent', {
      type: type === 'up' ? 'keyUp' : writes ? 'keyDown' : 'rawKeyDown',
      key,
      code,
      modifiers,
      windowsVirtualKeyCode: keyCode(key),
      ...(writes ? { text } : {}),
    });
    return;
  }
  const x = (Math.min(input.x, size.widthPx) * size.pageWidth) / size.widthPx;
  const y = (Math.min(input.y, size.heightPx) * size.pageHeight) / size.heightPx;
  if (input.kind === 'wheel') {
    const { deltaX, deltaY } = input;
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX,
      deltaY,
      modifiers,
    });
    return;
  }
  const { button, clickCount, type } = input;
  await cdp.send('Input.dispatchMouseEvent', {
    type: type === 'move' ? 'mouseMoved' : type === 'down' ? 'mousePressed' : 'mouseReleased',
    x,
    y,
    button,
    // While it moves with a button down, the page has to know which one.
    buttons: type === 'up' ? 0 : BUTTONS[button],
    clickCount,
    modifiers,
  });
}
