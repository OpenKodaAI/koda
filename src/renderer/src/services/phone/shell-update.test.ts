import { expect, it, vi } from 'vitest';
import { createShellUpdate, takeOver, TAKE_OVER } from './shell-update';

function setup(took: boolean) {
  const kept = new Map<string, string>();
  const deps = {
    buildId: '1',
    marks: {
      getItem: (name: string) => kept.get(name) ?? null,
      setItem: (name: string, value: string) => void kept.set(name, value),
    },
    takeOver: vi.fn(() => Promise.resolve(took)),
    reload: vi.fn(),
  };
  return { ...deps, greeted: createShellUpdate('updated', deps) };
}

it('L24 §6: loads again with the shell of the new build, once', async () => {
  const { greeted, reload } = setup(true);
  expect(await greeted({ coreBuildId: '1' })).toBe('stay');
  expect(reload).not.toHaveBeenCalled();
  expect(await greeted({ coreBuildId: '2' })).toBe('leave');
  // The server still had the old one: no loop.
  expect(await greeted({ coreBuildId: '2' })).toBe('stay');
  expect(reload).toHaveBeenCalledTimes(1);
});

it('L24 §6: goes on when no newer shell is there', async () => {
  const { greeted, reload, takeOver: asked } = setup(false);
  expect(await greeted({ coreBuildId: '2' })).toBe('stay');
  expect(await greeted({ coreBuildId: '2' })).toBe('stay');
  expect(asked).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
});

it('L30 §4.1: asks the waiting worker to take over and waits until it did', async () => {
  class Waiting extends EventTarget {
    state = 'installed';
    readonly postMessage = vi.fn((message: unknown) => {
      expect(message).toBe(TAKE_OVER);
      this.state = 'activated';
      this.dispatchEvent(new Event('statechange'));
    });
  }
  const waiting = new Waiting();
  const container = (next: Waiting | null) =>
    ({
      getRegistration: () =>
        Promise.resolve({ update: () => Promise.resolve(), waiting: next, installing: null }),
    }) as unknown as ServiceWorkerContainer;
  expect(await takeOver(container(waiting))).toBe(true);
  expect(await takeOver(container(null))).toBe(false);
});
