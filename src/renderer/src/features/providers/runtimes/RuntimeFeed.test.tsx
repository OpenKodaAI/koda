import { act, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { installed, runtimeScreen } from './runtime-test';
import { RuntimeList } from './RuntimeList';

afterEach(() => vi.useRealTimers());

it('L05 §9, L30 §5.6: Labs keeps the disabled state when an older read finishes after the feed refresh', async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const prior = new Promise<void>((resolve) => {
    release = resolve;
  });
  const list = vi
    .fn()
    .mockImplementationOnce(async () => {
      await prior;
      return [installed];
    })
    .mockResolvedValue([{ ...installed, flagEnabled: false }]);
  const h = runtimeScreen({ 'runtimes.list': list });
  h.show(<RuntimeList labs />);
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  await advance(0);
  expect(list).toHaveBeenCalledTimes(1);
  for (const seq of [2, 3]) {
    h.layer.cache.applyFeedItem({ topic: 'settings', entityId: null, op: 'invalidate', seq });
  }
  await advance(49);
  expect(list).toHaveBeenCalledTimes(1);
  await advance(1);
  release();
  await advance(100);
  const toggle = screen.getByRole('switch', { name: /Codex/ });
  expect(toggle).not.toBeChecked();
  expect(list).toHaveBeenCalledTimes(2);
});
