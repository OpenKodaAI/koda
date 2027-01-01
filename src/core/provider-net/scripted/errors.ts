import { APICallError } from 'ai';
import type { ScriptedError } from './schema';

/**
 * Scripted failures in the shapes the pinned `@ai-sdk/*` packages throw for real vendors (the same
 * shapes as `test/fake-model/errors.ts`), so provider-net's `sdkFailure` maps them unchanged.
 */

const URL = 'scripted://model';

function http(status: number, body: unknown, headers: Record<string, string> = {}): APICallError {
  return new APICallError({
    message: `scripted HTTP ${status}`,
    url: URL,
    requestBodyValues: {},
    statusCode: status,
    responseHeaders: { 'content-type': 'application/json', ...headers },
    responseBody: JSON.stringify(body),
    isRetryable: status === 429 || status >= 500,
  });
}

/** A dropped connection or stream, as `handleFetchError` reports one. */
export function droppedStream(): APICallError {
  const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  return new APICallError({
    message: 'Cannot connect to API: socket hang up',
    url: URL,
    requestBodyValues: {},
    cause,
    isRetryable: true,
  });
}

/** An unscripted call of a strict script (L28 AC 5): a vendor 400 the run fails on. */
export function unscripted(): APICallError {
  return http(400, { error: { type: 'invalid_request_error', message: 'no scripted turn left' } });
}

export function scriptedError(error: ScriptedError): Error {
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
      return droppedStream();
    case 'timeout':
      return new DOMException('The operation timed out', 'TimeoutError');
  }
}
