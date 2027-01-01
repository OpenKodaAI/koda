import { afterEach, describe, expect, it } from 'vitest';
import { approvalFacts, rememberApprovals, resetApprovalFacts } from './approval-facts';

afterEach(resetApprovalFacts);

describe('approval facts', () => {
  it('remembers the expiry and options, and a later read replaces an earlier one', () => {
    rememberApprovals([{ id: 'apr_1', expiresAt: '2026-12-12T10:00:00.000Z', options: ['deny'] }]);
    rememberApprovals([{ id: 'apr_1', expiresAt: null, options: ['allow-once', 'deny'] }]);
    expect(approvalFacts('apr_1')).toEqual({ expiresAt: null, options: ['allow-once', 'deny'] });
    expect(approvalFacts('apr_2')).toBeUndefined();
  });

  it('keeps the newest few hundred', () => {
    rememberApprovals(
      Array.from({ length: 260 }, (_, i) => ({ id: `apr_${i}`, expiresAt: null, options: [] })),
    );
    expect(approvalFacts('apr_0')).toBeUndefined();
    expect(approvalFacts('apr_259')).toBeDefined();
  });
});
