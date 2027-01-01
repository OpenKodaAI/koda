import { expect, it, onTestFinished, vi } from 'vitest';
import { inBackground } from './background';

it('R5769: a throw and a rejection of work that nobody waits for go to the log', async () => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  onTestFinished(() => void process.off('unhandledRejection', unhandled));
  const warn = vi.fn();
  const thrown = new Error('thrown');
  const rejected = new Error('rejected');
  expect(
    inBackground({ warn }, 'first', () => {
      throw thrown;
    }),
  ).toBe(false);
  expect(inBackground({ warn }, 'second', () => Promise.reject(rejected))).toBe(true);
  expect(inBackground({ warn }, 'third', () => 1)).toBe(true);
  await new Promise((resolve) => setImmediate(resolve));
  expect(warn.mock.calls.map(([, fields]) => fields as unknown)).toEqual([
    { what: 'first', error: thrown },
    { what: 'second', error: rejected },
  ]);
  expect(unhandled).not.toHaveBeenCalled();
});
