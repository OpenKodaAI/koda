import { expect, it, vi } from 'vitest';
import { FakeClock, KodaError } from '../../kernel';
import { createOfflineLimit } from './offline';
import { createSlot } from './slot';
import type { LinkState } from './state';

it('R5769: the runs of a host stop a minute later when the offline limit could not be stored', () => {
  const clock = new FakeClock(1_000);
  const values: Record<string, number> = { maxOfflineMs: 5_000, lastLinkedAt: 1_000 };
  const pausedOffline = vi.fn();
  const pause = vi.fn(() => ['run_1']);
  pause.mockImplementationOnce(() => {
    throw new KodaError('storage.disk_full');
  });
  const warn = vi.fn();
  const limit = createOfflineLimit({
    clock,
    state: { get: (key: string) => values[key], pausedOffline } as unknown as LinkState,
    linked: () => false,
    pause,
    logger: { warn },
  });
  limit.watch();
  clock.advance(5_000);
  expect(warn).toHaveBeenCalledOnce();
  expect(pausedOffline).not.toHaveBeenCalled();
  clock.advance(60_000);
  expect(pausedOffline).toHaveBeenCalledWith(['run_1']);
  limit.stop();
});

it('R5769: the end of a link reaches every listener, also after one that failed', async () => {
  const slot = createSlot({ warn: () => undefined });
  const second = vi.fn();
  slot.onFree(() => {
    throw new KodaError('storage.disk_full');
  });
  slot.onFree(second);
  const closed = Promise.resolve();
  await slot.take({ closed } as unknown as Parameters<typeof slot.take>[0]);
  await vi.waitFor(() => expect(second).toHaveBeenCalledOnce());
  expect(slot.live()).toBeUndefined();
});
