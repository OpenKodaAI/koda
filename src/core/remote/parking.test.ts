import { expect, it, vi } from 'vitest';
import { MAX_WAITING, createParking } from './parking';

/** Calls of a phone that wait (L24 §3.4). The composed rules are in `compose/m10-parked-calls`. */

function rig() {
  let next = 0;
  const approvals = {
    raise: vi.fn(() => ({ approvalId: `apr_${(next += 1).toString()}` })),
    withdraw: vi.fn(),
    withdrawAll: vi.fn(),
    touch: vi.fn(),
  };
  const parking = createParking(approvals);
  const wait = (deviceId = 'a', signal?: AbortSignal) => {
    const call = { principal: 'device:dev_1', path: 'x.y', rows: [], digest: 'd', signal } as const;
    return parking.wait(deviceId, call).then(
      () => 'runs',
      (error: { code: string }) => error.code,
    );
  };
  return { approvals, parking, wait };
}
const by = 'local-desktop' as const;

it('a call ends once, whatever comes after its answer', async () => {
  const { approvals, parking, wait } = rig();
  const [yes, no, late] = [wait(), wait(), wait()];
  parking.settled('apr_1', { answer: 'allow-once', by });
  parking.settled('apr_1', { answer: 'deny', by });
  parking.settled('apr_2', { answer: 'deny', by });
  parking.settled('apr_2', { answer: 'allow-once', by });
  parking.settled('apr_3', { answer: 'expired' });
  parking.settled('apr_9', { answer: 'allow-once', by });
  expect(await Promise.all([yes, no, late])).toEqual([
    'runs',
    'remote.call_denied',
    'remote.call_expired',
  ]);
  parking.endDevice('a');
  expect(approvals.withdraw).not.toHaveBeenCalled();
});

it('a call whose caller left is taken back, and an answer after that runs nothing', async () => {
  const { approvals, parking, wait } = rig();
  const left = new AbortController();
  const call = wait('a', left.signal);
  left.abort();
  parking.settled('apr_1', { answer: 'allow-once', by });
  expect(await call).toBe('remote.call_denied');
  expect(approvals.withdraw.mock.calls).toEqual([['apr_1']]);
  expect(parking.digestOf('apr_1')).toBeUndefined();
  // It was gone before anybody was asked.
  expect(await wait('a', left.signal)).toBe('remote.call_denied');
  expect(approvals.raise).toHaveBeenCalledOnce();
});

it('a device that is gone takes its own calls with it, and no others', async () => {
  const { parking, wait } = rig();
  const [mine, other] = [wait('a'), wait('b')];
  parking.endDevice('a');
  expect(await mine).toBe('remote.call_denied');
  parking.settled('apr_2', { answer: 'allow-once', by });
  expect(await other).toBe('runs');
});

it('a device cannot bury the person in questions', async () => {
  const { approvals, parking, wait } = rig();
  const calls = Array.from({ length: MAX_WAITING }, () => wait('a'));
  expect(await wait('a')).toBe('rpc.rate_limited');
  expect(approvals.raise).toHaveBeenCalledTimes(MAX_WAITING);
  const other = wait('b');
  parking.stop();
  expect(new Set(await Promise.all([...calls, other]))).toEqual(new Set(['remote.call_denied']));
  // Nothing waits in a Core that ends.
  expect(await wait('b')).toBe('remote.call_denied');
  expect(approvals.raise).toHaveBeenCalledTimes(MAX_WAITING + 1);
});
