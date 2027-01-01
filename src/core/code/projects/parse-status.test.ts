import { expect, it } from 'vitest';
import { testKernel } from '../../kernel/testing';
import { parseStatus, parseStats } from './parse-status';

it('L20 §8: porcelain and numstat cross the worker threshold and preserve names, renames and counts', async () => {
  const { clock } = testKernel();
  const data = '? x\0'.repeat(2000);
  const absent = new URL('./missing-worker.ts', import.meta.url);
  expect((await parseStatus(clock, data, undefined, absent)).changes).toHaveLength(2000);
  await expect(parseStatus(clock, data + '? y\0', undefined, absent)).rejects.toMatchObject({
    code: 'core.internal',
  });
  const status = await parseStatus(
    clock,
    '# branch.head main\0' +
      data +
      '2 RM N... 100644 100644 100644 a b R100 new name.md\0old name.md\0',
  );
  expect(status.branch).toBe('main');
  expect(status.changes).toHaveLength(2002);
  expect(status.changes.at(-1)).toMatchObject({
    path: 'new name.md',
    previousPath: 'old name.md',
    staged: false,
  });
  const result = await parseStats(
    clock,
    '-\t-\tx\0'.repeat(2000) + '12\t4\t\0old name.md\0new name.md\0',
  );
  expect(result).toEqual([
    ['x', { added: 0, removed: 0 }],
    ['new name.md', { added: 12, removed: 4 }],
  ]);
});
it('L20 §8: cancellation and deadline stop parsing without an inline retry', async () => {
  const { clock } = testKernel();
  const data = '? x\0'.repeat(2001);
  const ctrl = new AbortController();
  const pending = parseStatus(clock, data, ctrl.signal);
  ctrl.abort();
  await expect(pending).rejects.toMatchObject({ code: 'rpc.cancelled' });
  const late = parseStatus(clock, data);
  clock.advance(15000);
  await expect(late).rejects.toMatchObject({ code: 'rpc.timeout' });
  await expect(parseStatus(clock, data + 'bad\0')).rejects.toMatchObject({ code: 'core.internal' });
  expect(clock.nextDueIn()).toBeUndefined();
});
