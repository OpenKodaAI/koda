import { APICallError } from 'ai';
import type { FakeError } from './schema';

/**
 * Scripted failures in the shapes the pinned `@ai-sdk/*` packages throw for real vendors, so the
 * runtime's error mapping (provider-net `sdkFailure`, L04 §6) runs unchanged against the fake.
 */

/** Thrown for an unexpected call of a strict script (L28 AC 5) or a misuse of the fake. */
export class FakeModelError extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message);
    this.name = 'FakeModelError';
  }
}

const URL = 'fake://model';

function http(status: number, body: unknown, headers: Record<string, string> = {}): APICallError {
  return new APICallError({
    message: `fake HTTP ${status}`,
    url: URL,
    requestBodyValues: {},
    statusCode: status,
    responseHeaders: { 'content-type': 'application/json', ...headers },
    responseBody: JSON.stringify(body),
    isRetryable: status === 429 || status >= 500,
  });
}

/** A dropped connection or stream, as `handleFetchError` reports one. */
export function networkError(): APICallError {
  const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  return new APICallError({
    message: 'Cannot connect to API: socket hang up',
    url: URL,
    requestBodyValues: {},
    cause,
    isRetryable: true,
  });
}

export function vendorError(error: FakeError): Error {
  switch (error.kind) {
    case 'rate_limit':
      return http(
        429,
        { error: { type: 'rate_limit_error', message: 'rate limited' } },
        { 'retry-after': String(error.retryAfterS) },
      );
    case 'auth':
      return http(401, { error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    case 'overloaded':
      return http(529, { error: { type: 'overloaded_error', message: 'Overloaded' } });
    case 'context_length':
      return http(400, {
        error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens' },
      });
    case 'billing':
      return http(402, { error: { message: 'Insufficient credits' } });
    case 'network':
      return networkError();
    case 'timeout':
      return new DOMException('The operation timed out', 'TimeoutError');
  }
}
