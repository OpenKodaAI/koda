import { describe, expect, it } from 'vitest';
import { settingsExpiry } from './deps';

describe('agent input expiry (L09 §5.8.1)', () => {
  it('reads guardrails.approvalExpiry.* at each request, with the defaults when unset or invalid', () => {
    const values = new Map<string, unknown>();
    const expiry = settingsExpiry({ get: (key) => values.get(key) });
    expect(expiry.expiryMs(true)).toBe(30 * 60_000);
    expect(expiry.expiryMs(false)).toBe(24 * 3_600_000);
    values.set('guardrails.approvalExpiry.unattendedMinutes', 5);
    values.set('guardrails.approvalExpiry.attendedMinutes', 'x');
    expect(expiry.expiryMs(true)).toBe(5 * 60_000);
    expect(expiry.expiryMs(false)).toBe(24 * 3_600_000);
  });
});
