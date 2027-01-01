import { describe, expect, it } from 'vitest';
import { sample } from '../../../../test/fixtures/timing';
import { migratedTestDb } from '../../db/testing';
import { fakeVendor, intakeHarness, issue, sourceOf } from './testing';

/**
 * Run with KODA_WORK_BENCH=local. A signed delivery of 256 KiB from its bytes to its stored event
 * (L18 §8). What the vendor needs to answer a question about the change is not part of it.
 */

const LARGE = 256 * 1024;

describe.runIf(process.env['KODA_WORK_BENCH'] === 'local')('deliveries (L18 §8)', () => {
  it('verifies, compares and stores', async () => {
    const vendor = fakeVendor();
    const x = intakeHarness(migratedTestDb(), [sourceOf('linear', vendor)]);
    const accountId = x.addAccount('linear');
    await x.watch('linear', 'issue.status_changed', { scope: { kind: 'team', ids: ['T1'] } });
    const { token } = await x.subscribe('linear', accountId);
    const body = { filler: 'x'.repeat(LARGE - 13) };
    let n = 0;
    const seen = (status: string) => issue('i1', { state: { status }, version: String((n += 1)) });
    vendor.state.delivery = [seen('todo')];
    expect((await x.deliver(token, 'first', body)).status).toBe(202);
    const statuses = new Set<number>();
    const delivery = await sample(100, async () => {
      vendor.state.delivery = [seen(n % 2 ? 'done' : 'todo')];
      statuses.add((await x.deliver(token, `d${String(n)}`, body)).status);
    });
    console.warn('[work] a delivery of 256 KiB', JSON.stringify(delivery));
    await x.flush();
    expect([...statuses]).toEqual([202]);
    expect(x.received()).toHaveLength(101);
    x.close();
    expect(delivery.p95).toBeLessThanOrEqual(30);
  });
});
