import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useKeyboardHeight } from './use-keyboard-height';

const view = Object.assign(new EventTarget(), { height: 0, scale: 1 });
const given = () => document.documentElement.style.getPropertyValue('--keyboard-height');
const becomes = (height: number, scale = 1) =>
  act(() => {
    Object.assign(view, { height, scale });
    view.dispatchEvent(new Event('resize'));
  });

beforeEach(() => {
  view.height = window.innerHeight;
  vi.stubGlobal('visualViewport', view);
  vi.stubGlobal('scrollTo', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

it('gives the height of the keyboard while it is open', () => {
  const { unmount } = renderHook(useKeyboardHeight);
  expect(given()).toBe('');
  becomes(window.innerHeight - 300);
  expect(given()).toBe('300px');
  expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  becomes(window.innerHeight);
  expect(given()).toBe('');
  becomes(window.innerHeight - 300);
  unmount();
  expect(given()).toBe('');
});

it('takes neither the bar of the browser nor a zoom for a keyboard', () => {
  renderHook(useKeyboardHeight);
  becomes(window.innerHeight - 60);
  expect(given()).toBe('');
  becomes(window.innerHeight / 2, 2);
  expect(given()).toBe('');
});
