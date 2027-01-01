import { describe, expect, it, vi } from 'vitest';
import type { TakeoverInput } from '@/services';
import { InputQueue } from './input-queue';
import { isReleaseChord, keyInput, pointOf, textInputs, wheelInput } from './takeover-input';

const held = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
const key = (more: Partial<Parameters<typeof keyInput>[0]>) =>
  keyInput({ ...held, type: 'keydown', key: 'a', code: 'KeyA', ...more });

describe('input of a take-over (L23 §5.8)', () => {
  it('L23 AC 37: a point of the view is the same point of the page', () => {
    const area = { left: 100, top: 50, width: 640, height: 400 };
    const size = { widthPx: 1_280, heightPx: 800 };
    expect(pointOf({ clientX: 420, clientY: 250 }, area, size)).toEqual({ x: 640, y: 400 });
    expect(pointOf({ clientX: 0, clientY: 9_999 }, area, size)).toEqual({ x: 0, y: 800 });
  });

  it('sends keys, and their text only when they write', () => {
    expect(key({})).toEqual({
      kind: 'key',
      type: 'down',
      key: 'a',
      code: 'KeyA',
      text: 'a',
      modifiers: [],
    });
    expect(key({ type: 'keyup' })).not.toHaveProperty('text');
    expect(key({ key: 'Escape', code: 'Escape' })).toMatchObject({ key: 'Escape' });
    expect(key({ key: 'c', ctrlKey: true })).toMatchObject({ modifiers: ['control'] });
  });

  it('sends a character of AltGr or Option as text', () => {
    const altGr = { getModifierState: (name: string) => name === 'AltGraph' };
    const press = { key: '@', altKey: true, ctrlKey: true, ...altGr };
    expect(key(press)).toEqual({ kind: 'text', text: '@' });
    expect(key({ ...press, type: 'keyup' })).toBeUndefined();
    expect(key({ key: 'ø', altKey: true })).toEqual({ kind: 'text', text: 'ø' });
  });

  it('leaves an input method and the paste chord to the browser', () => {
    expect(key({ isComposing: true })).toBeUndefined();
    expect(key({ key: 'Dead' })).toBeUndefined();
    expect(key({ key: 'v', metaKey: true })).toBeUndefined();
  });

  it('only Shift and Escape together give the keyboard back', () => {
    expect(isReleaseChord({ key: 'Escape', shiftKey: true })).toBe(true);
    expect(isReleaseChord({ key: 'Escape', shiftKey: false })).toBe(false);
  });

  it('splits a long paste without breaking a character', () => {
    const parts = textInputs('x'.repeat(1_999) + '😀' + 'y');
    expect(parts).toEqual([
      { kind: 'text', text: 'x'.repeat(1_999) },
      { kind: 'text', text: '😀y' },
    ]);
    expect(textInputs('')).toEqual([]);
  });

  it('turns lines of a wheel into pixels, inside the limit', () => {
    const wheel = { ...held, deltaX: 0, deltaY: 3, deltaMode: 1 };
    expect(wheelInput(wheel, { x: 1, y: 2 })).toMatchObject({ deltaY: 48 });
    expect(wheelInput({ ...wheel, deltaY: 1e9 }, { x: 1, y: 2 })).toMatchObject({ deltaY: 10_000 });
  });
});

describe('order of the input', () => {
  const move = (x: number): TakeoverInput => ({
    kind: 'mouse',
    type: 'move',
    x,
    y: 0,
    button: 'none',
    clickCount: 0,
    modifiers: [],
  });
  const text = (value: string): TakeoverInput => ({ kind: 'text', text: value });

  it('melts moves that wait and keeps everything else in order', async () => {
    let next: () => void = () => {};
    const sent: TakeoverInput[] = [];
    const queue = new InputQueue((input) => {
      sent.push(input);
      return new Promise((resolve) => (next = () => resolve(true)));
    });
    for (const input of [move(1), move(2), move(3), text('a'), move(4)]) queue.push(input);
    for (let step = 0; step < 4; step += 1) {
      next();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(sent).toEqual([move(1), move(3), text('a'), move(4)]);
  });

  it('throws the rest away after a refusal', async () => {
    const send = vi.fn(() => Promise.resolve(false));
    const queue = new InputQueue(send);
    queue.push(text('a'));
    queue.push(text('b'));
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await Promise.resolve();
    queue.push(text('c'));
    expect(send).toHaveBeenLastCalledWith(text('c'));
  });
});
