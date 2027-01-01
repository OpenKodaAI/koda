import { expect, it, onTestFinished, vi } from 'vitest';
import { fullDisk, migratedTestDb } from '../../db/testing';
import type { ApprovalsService, LimitsService } from '../../guardrails';
import { callApprovals } from './m10-device-calls';

it('R5769: a question whose caller left on a full disk is taken back later', () => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const withdrawCall = vi.fn();
  const service = { raise: () => ({ approvalId: 'apr_1' }), withdrawCall };
  const { approvals } = callApprovals(
    t,
    service as unknown as ApprovalsService,
    {} as unknown as LimitsService,
  );
  const room = fullDisk(t.db);
  // A listener of a signal calls it, where a throw would end the Core.
  approvals.withdraw('apr_1');
  expect(withdrawCall).not.toHaveBeenCalled();
  room();
  t.clock.advance(1_000);
  expect(withdrawCall).toHaveBeenCalledWith(expect.anything(), 'apr_1');
});
