import { ProviderUsageRowSchema } from '@koda/contracts/entities/reports';
import { expect, it } from 'vitest';
import { reportPlans } from './plans';

const NOW = Date.parse('2026-07-15T12:00:00Z');

it('R4671: a connection with many long plan names still fits its row', () => {
  const connectionId = 'prv_01JT0000000000000000000RP1';
  const periods = Array.from({ length: 12 }, (_, i) => ({
    connectionId,
    credentialId: `crd_${i}`,
    name: String(i).padStart(80, 'plan '),
    monthlyMicro: null,
    from: 0,
    to: null,
  }));
  const plans = reportPlans(
    { periods: () => periods, windows: () => [] },
    { from: '2026-07-15', to: '2026-07-15', buckets: ['2026-07-15'] } as never,
    'UTC',
    NOW,
  );
  const plan = plans.of(connectionId);
  expect(plan?.name).toMatch(/11 \+ /);
  expect(ProviderUsageRowSchema.shape.plan.safeParse(plan).success).toBe(true);
});
