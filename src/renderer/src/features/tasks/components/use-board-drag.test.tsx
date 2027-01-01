import { act, renderHook } from '@testing-library/react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useBoardDrag } from './use-board-drag';

const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

function element(rect: DOMRect) {
  const node = document.createElement('div');
  node.getBoundingClientRect = () => rect;
  return node;
}

function fire(type: string, clientX = 300, clientY = 100) {
  const event = new MouseEvent(type, { clientX, clientY, bubbles: true });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  act(() => void window.dispatchEvent(event));
}

describe('a card held over another column', () => {
  const onDrop = vi.fn();

  const card = element(box(10, 10, 180, 60));

  function press(startPointer: ReturnType<typeof useBoardDrag>['startPointer']) {
    const event = { button: 0, pointerId: 1, clientX: 20, clientY: 20 };
    act(() =>
      startPointer(
        'tsk_1',
        'todo',
      )({
        ...event,
        target: card,
        currentTarget: card,
      } as unknown as ReactPointerEvent<HTMLElement>),
    );
  }

  function hold() {
    const scroller = { current: document.createElement('div') };
    const { result } = renderHook(() => useBoardDrag(scroller, onDrop, true));
    act(() => {
      result.current.registerColumn('todo')(element(box(0, 0, 200, 600)));
      result.current.registerColumn('done')(element(box(200, 0, 200, 600)));
    });
    press(result.current.startPointer);
    fire('pointermove');
    expect(result.current.drag).toMatchObject({ taskId: 'tsk_1', overStatus: 'done' });
    return result;
  }

  beforeEach(() => onDrop.mockReset());

  it('moves when it is released', () => {
    const result = hold();
    fire('pointerup');
    expect(onDrop).toHaveBeenCalledExactlyOnceWith('tsk_1', 'done', null);
    expect(result.current.drag).toBeNull();
  });

  it.each(['pointercancel', 'blur'])(
    'stays where it was on %s, also with the next release',
    (type) => {
      const result = hold();
      fire(type);
      expect(result.current.drag).toBeNull();
      fire('pointermove');
      fire('pointerup');
      expect(onDrop).not.toHaveBeenCalled();
      expect(result.current.drag).toBeNull();
    },
  );

  it('opens with the first click after a drag that Esc ended', async () => {
    const result = hold();
    act(
      () =>
        void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    // The click of this release belongs to the drag.
    fire('pointerup');
    expect(result.current.consumeClick()).toBe(true);
    await new Promise((done) => setTimeout(done, 5));
    expect(result.current.consumeClick()).toBe(false);
  });

  it('opens with the first click after a gesture that the system took', () => {
    const result = hold();
    fire('pointercancel');
    press(result.current.startPointer);
    fire('pointerup', 20, 20);
    expect(result.current.consumeClick()).toBe(false);
  });
});
