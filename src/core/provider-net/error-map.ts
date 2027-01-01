import { KodaError, type KodaErrorCode } from '../kernel';
import type { SecretRedactor } from '../secrets';
import { parseRetryHint } from './retry-hints';

/**
 * Vendor HTTP failures → L04 §6 codes (M2 breakdown §3 D item 4). The raw body passes
 * `redactor.redact` (the key just used was primed by `SecretStore.resolve`, so an echo is caught by
 * layer 1) and is cut to 2 KiB before it becomes `KodaError.detail`; it never goes into an event,
 * a log line or `last_error` (which stores the code only). Body markers are `m2-verify` item 5.
 */

export const DETAIL_MAX = 2_048;

/**
 * An error body is classified and redacted from its first 64 KiB only: the funnel stops reading
 * there, and a body handed over whole (the AI SDK's `APICallError`) is cut here first.
 */
export const ERROR_BODY_MAX = 64 * 1024;

/** A mapped failure and the server's retry hint, if it gave one (L04 §5.10). */
export interface ProviderFailure {
  error: KodaError;
  /** Delay the server asked for, in ms; `undefined` without a hint. */
  retryAfterMs: number | undefined;
}

export interface HttpFailure {
  status: number;
  headers: Headers;
  body: string;
}

const BILLING = [
  'insufficient_quota', // OpenAI 429
  'credit balance is too low', // Anthropic 400
  'insufficient credits', // OpenRouter 402
  'insufficient_balance', // DeepSeek 402
  'insufficient balance',
  'billing',
  'payment required',
];

const CONTEXT = [
  'context_length_exceeded', // OpenAI
  'maximum context length',
  'prompt is too long', // Anthropic
  'input token count', // Google "The input token count (n) exceeds the maximum…"
  'exceeds the maximum number of tokens',
  'too many tokens',
  'context window',
];

const FILTERED = ['content_filter', 'content_policy_violation', 'safety', 'blocked by'];

const MODEL_GONE = [
  'model_not_found',
  'does not exist',
  'not found',
  'deprecated',
  'decommissioned',
];

function has(body: string, needles: readonly string[]): boolean {
  const lower = body.toLowerCase();
  return needles.some((n) => lower.includes(n));
}

/** The code for a status and body, before redaction. */
export function codeFor(status: number, body: string): KodaErrorCode {
  if (status === 401 || status === 403) return 'provider.auth_failed';
  if (status === 402) return 'provider.billing';
  if (status === 429) return has(body, BILLING) ? 'provider.billing' : 'provider.rate_limited';
  if (status === 408) return 'provider.timeout';
  if (status === 413) return 'provider.context_overflow';
  if (status === 409 || status === 425 || status === 529 || status >= 500)
    return 'provider.overloaded';
  if (status === 404)
    return has(body, MODEL_GONE) ? 'provider.model_unavailable' : 'provider.bad_response';
  if (status === 400 || status === 422) {
    if (has(body, BILLING)) return 'provider.billing';
    if (has(body, CONTEXT)) return 'provider.context_overflow';
    if (has(body, FILTERED)) return 'provider.content_filtered';
    if (has(body, ['model_not_found', 'unknown model', 'invalid model']))
      return 'provider.model_unavailable';
  }
  return 'provider.bad_response';
}

/** Redacts and cuts vendor text for `KodaError.detail` (L03 §5.6). */
export function safeDetail(text: string, redactor: Pick<SecretRedactor, 'redact'>): string {
  const redacted = redactor.redact(text).text;
  return redacted.length > DETAIL_MAX ? `${redacted.slice(0, DETAIL_MAX)}…` : redacted;
}

export function mapHttpFailure(
  failure: HttpFailure,
  redactor: Pick<SecretRedactor, 'redact'>,
  now: number,
): ProviderFailure {
  const body =
    failure.body.length > ERROR_BODY_MAX ? failure.body.slice(0, ERROR_BODY_MAX) : failure.body;
  const code = codeFor(failure.status, body);
  const detail = safeDetail(`HTTP ${failure.status}: ${body}`, redactor);
  // A 4xx we could not classify is a request the vendor rejected: retrying will not help.
  const options =
    code === 'provider.bad_response' && failure.status >= 400 && failure.status < 500
      ? { detail, retryable: false }
      : { detail };
  return {
    error: new KodaError(code, options),
    retryAfterMs: parseRetryHint(failure.headers, now, failure.status),
  };
}

/** Reads an error response body (capped by the funnel) and maps it. */
export async function failureOf(
  response: Response,
  redactor: Pick<SecretRedactor, 'redact'>,
  now: number,
): Promise<ProviderFailure> {
  // A body over the cap or cut mid-way still maps by its status.
  const body = await response.text().catch(() => '');
  return mapHttpFailure(
    { status: response.status, headers: response.headers, body },
    redactor,
    now,
  );
}
