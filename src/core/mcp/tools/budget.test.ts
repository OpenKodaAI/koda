import { it, expect, vi } from 'vitest';
import { FakeClock } from '../../kernel';
import { createInternalBudget } from './budget';

it('L15 AC 29: one account admits 60 internal reads, waits for refill and preserves other budgets', async () => {
  const clock = new FakeClock();
  const acquire = createInternalBudget(clock);
  for (let n = 0; n < 60; n++) await acquire('server', 'account');
  const resume = vi.fn();
  const pending = acquire('alias', 'account').then(resume);
  await acquire('server', null);
  await acquire('server', 'other');
  clock.advance(999);
  await Promise.resolve();
  expect(resume).not.toHaveBeenCalled();
  clock.advance(1);
  await pending;
  expect(resume).toHaveBeenCalledOnce();
});

it('a cancelled wait cannot claim the next token or block another reader', async () => {
  const clock = new FakeClock();
  const acquire = createInternalBudget(clock);
  for (let n = 0; n < 60; n++) await acquire('id', null);
  const stop = new AbortController();
  const waiting = acquire('id', null, stop.signal);
  const next = acquire('id', null);
  stop.abort();
  await expect(waiting).rejects.toMatchObject({ code: 'rpc.cancelled' });
  clock.advance(1_000);
  await next;
  await expect(acquire('id', null, stop.signal)).rejects.toMatchObject({ code: 'rpc.cancelled' });
});
