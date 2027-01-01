import { it, expect, vi } from 'vitest';
import { receiveFlow } from './flow';

it('L16 AC 3: preserves the duplicate notice and tool preview on the first completed event', () => {
  const receive = vi.fn();
  const done = {
    state: 'completed',
    accountId: 'acc_one',
    notice: { key: 'integrations.account_exists' },
    tools: [],
  };
  const read = receiveFlow(receive);
  read({ type: 'items', items: [{ state: 'exchanging' }, done], cursor: 2 });
  read({ type: 'end', reason: 'complete' });
  expect(receive).toHaveBeenCalledTimes(2);
  expect(receive).toHaveBeenLastCalledWith(done);
});
it('L16 AC 38: cancellation is terminal and ignores late completion', () => {
  const receive = vi.fn();
  const read = receiveFlow(receive);
  read({
    type: 'items',
    items: [{ state: 'cancelled' }, { state: 'completed', accountId: 'acc_other' }],
    cursor: 1,
  });
  expect(receive).toHaveBeenCalledExactlyOnceWith({ state: 'cancelled' });
});
it('L16 AC 10: a stream ending without an account cannot report success', () => {
  const receive = vi.fn();
  receiveFlow(receive)({ type: 'end', reason: 'shutdown' });
  expect(receive).toHaveBeenCalledExactlyOnceWith({ state: 'interrupted' });
});
