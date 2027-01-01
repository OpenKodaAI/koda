import { describe, expect, it } from 'vitest';
import { createRedactor } from '../secrets';
import { DETAIL_MAX, codeFor, mapHttpFailure } from './error-map';
import { CANARY_KEY } from './testing';

describe('vendor error mapping (L04 §6, m2-verify item 5)', () => {
  it.each([
    [401, '{"error":{"type":"authentication_error"}}', 'provider.auth_failed'],
    [403, '{"error":{"code":"PERMISSION_DENIED"}}', 'provider.auth_failed'],
    [402, '{"error":{"message":"Insufficient credits"}}', 'provider.billing'],
    [429, '{"error":{"code":"insufficient_quota"}}', 'provider.billing'],
    [429, '{"error":{"type":"rate_limit_error"}}', 'provider.rate_limited'],
    [400, '{"error":{"message":"Your credit balance is too low"}}', 'provider.billing'],
    [400, '{"error":{"code":"context_length_exceeded"}}', 'provider.context_overflow'],
    [400, '{"error":{"message":"prompt is too long: 210000 tokens"}}', 'provider.context_overflow'],
    [
      400,
      '{"error":{"message":"The input token count (2000000) exceeds the maximum number of tokens allowed"}}',
      'provider.context_overflow',
    ],
    [413, 'too large', 'provider.context_overflow'],
    [400, '{"error":{"code":"content_filter"}}', 'provider.content_filtered'],
    [404, '{"error":{"code":"model_not_found"}}', 'provider.model_unavailable'],
    [404, '<html>nothing here</html>', 'provider.bad_response'],
    [408, '', 'provider.timeout'],
    [409, '', 'provider.overloaded'],
    [500, '', 'provider.overloaded'],
    [503, '', 'provider.overloaded'],
    [529, '{"type":"error","error":{"type":"overloaded_error"}}', 'provider.overloaded'],
    [400, '{"error":"something else"}', 'provider.bad_response'],
  ])('HTTP %i %s → %s', (status, body, code) => {
    expect(codeFor(status, body)).toBe(code);
  });

  it('marks an unclassified 4xx as not retryable and a 5xx as retryable', () => {
    const none = { redact: (text: string) => ({ text, hits: 0 }) };
    const bad = mapHttpFailure({ status: 400, headers: new Headers(), body: '?' }, none, 0);
    expect(bad.error).toMatchObject({ code: 'provider.bad_response', retryable: false });
    const busy = mapHttpFailure(
      { status: 503, headers: new Headers({ 'retry-after': '3' }), body: '' },
      none,
      0,
    );
    expect(busy).toMatchObject({
      error: { code: 'provider.overloaded', retryable: true },
      retryAfterMs: 3_000,
    });
  });

  it('redacts an echoed key and cuts the detail to 2 KiB (M2 breakdown §4.1 rule 3)', () => {
    const redactor = createRedactor();
    redactor.prime('call', [CANARY_KEY], 'provider key');
    const body = `{"error":{"message":"Incorrect API key provided: ${CANARY_KEY}. ${'x'.repeat(5_000)}"}}`;
    const { error } = mapHttpFailure({ status: 401, headers: new Headers(), body }, redactor, 0);
    expect(error.code).toBe('provider.auth_failed');
    expect(error.detail).not.toContain(CANARY_KEY);
    expect(error.detail?.length).toBeLessThanOrEqual(DETAIL_MAX + 1);
    expect(JSON.stringify(error.toJSON())).not.toContain(CANARY_KEY);
    // Layer 2 patterns catch a key the vault never saw.
    const other = mapHttpFailure(
      {
        status: 401,
        headers: new Headers(),
        body: 'bad key sk-proj-abcdefghijklmnopqrstuvwxyz0123456789',
      },
      createRedactor(),
      0,
    );
    expect(other.error.detail).not.toContain('sk-proj-abcdefghijklmnopqrstuvwxyz0123456789');
  });
});
