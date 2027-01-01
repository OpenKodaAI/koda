import { expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { createClocks } from './clocks';

type Args = Parameters<typeof createClocks>;

it('R5769: a host forgets what it was trusted with a minute after a write that failed', () => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const values: Record<string, unknown> = { enabled: true, orphanAfterMs: 5_000 };
  const seen = t.clock.now();
  const set = vi.fn((patch: Record<string, unknown>) => void Object.assign(values, patch));
  set.mockImplementationOnce(() => {
    throw new KodaError('storage.disk_full');
  });
  const wipe = vi.fn();
  const clocks = createClocks(
    {
      ...{ db: t.db, clock: t.clock, logger: t.logger },
      ...{ vault: { wipe }, engine: {}, moreToSpend: () => undefined, wake: () => undefined },
    } as unknown as Args[0],
    {
      state: {
        get: (key: string) => values[key],
        set,
        installs: () => [],
        lastDesktopAt: () => seen,
      },
      gate: {},
      time: { look: () => ({ now: t.clock.now(), leapt: false }) },
    } as unknown as Args[1],
  );
  clocks.start();
  onTestFinished(clocks.stop);
  t.clock.advance(5_000);
  expect(wipe).not.toHaveBeenCalled();
  t.clock.advance(60_000);
  expect(wipe).toHaveBeenCalledWith('orphan_deleted');
});
