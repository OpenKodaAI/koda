import { KodaError } from '../../kernel';
import { read } from '../native/request';
import type { AccountEventDeps } from './ports';

/** One guarded request to a vendor API. It is not repeated: the next poll is the retry. */

const TIMEOUT = 30_000;
const LIMIT = 8 * 1024 * 1024;
const MINUTE = 60_000;

export interface VendorRequest {
  origin: string;
  path: string;
  query?: readonly (readonly [string, string])[];
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers: Readonly<Record<string, string>>;
  json?: unknown;
  form?: readonly (readonly [string, string])[];
  /** Values that an answer must not repeat. */
  secret: string;
  signal: AbortSignal;
}

export interface VendorAnswer {
  status: number;
  data: unknown;
  headers: Headers;
}

export const malformed = () => new KodaError('net.unreachable', { detail: 'unexpected answer' });

export function retryAfter(value: string | null, now: number): number {
  if (value === null) return MINUTE;
  const wait = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - now;
  return Number.isFinite(wait) && wait > 0 ? wait : MINUTE;
}

export const limited = (retryAfterMs: number) =>
  new KodaError('rpc.rate_limited', { params: { retryAfterMs } });

function bodyOf({ json, form }: VendorRequest) {
  if (json !== undefined)
    return { body: JSON.stringify(json), type: { 'content-type': 'application/json' } };
  if (form)
    return {
      body: new URLSearchParams(form.map(([key, value]) => [key, value])).toString(),
      type: { 'content-type': 'application/x-www-form-urlencoded' },
    };
  return { body: null, type: {} };
}

/** `allow` names the refusals that the caller reads itself. */
export async function send(
  { transport, clock }: Pick<AccountEventDeps, 'transport' | 'clock'>,
  request: VendorRequest,
  allow: readonly number[] = [],
): Promise<VendorAnswer> {
  const { origin, secret } = request;
  const url = new URL(request.path, origin);
  if (url.origin !== origin) throw new KodaError('integrations.host_not_allowed');
  for (const [key, value] of request.query ?? []) url.searchParams.append(key, value);
  const timeout = new AbortController();
  const cancel = clock.setTimer(TIMEOUT, () => timeout.abort());
  try {
    const { body, type } = bodyOf(request);
    const response = await transport.send(
      new Request(url, {
        method: request.method ?? 'GET',
        headers: { accept: 'application/json', ...type, ...request.headers },
        body,
        redirect: 'manual',
        signal: AbortSignal.any([timeout.signal, request.signal]),
      }),
      { kind: 'integration', origins: [origin] },
    );
    const { status, headers } = response;
    if (response.redirected || (!response.ok && !allow.includes(status))) {
      await response.body?.cancel();
      if (status === 429) throw limited(retryAfter(headers.get('retry-after'), clock.now()));
      if (status === 401) throw new KodaError('integrations.account_expired');
      if (status === 403) throw new KodaError('integrations.scope_missing');
      throw malformed();
    }
    const text = (await read(response, LIMIT)).toString('utf8');
    if (secret !== '' && text.includes(secret)) throw malformed();
    return { status, headers, data: text === '' ? {} : (JSON.parse(text) as unknown) };
  } catch (error) {
    if (error instanceof KodaError) throw error;
    throw error instanceof SyntaxError
      ? malformed()
      : new KodaError(timeout.signal.aborted ? 'net.timeout' : 'net.unreachable');
  } finally {
    cancel();
  }
}

/** With the separate credential a refusal says nothing about the account. */
export async function withApi<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof KodaError && error.code === 'integrations.account_expired')
      throw new KodaError('integrations.api_credential_invalid');
    throw error;
  }
}

/** The vendor's clock, so that a wrong one here loses nothing. */
export function vendorNow(headers: Headers, fallback: number): number {
  const date = Date.parse(headers.get('date') ?? '');
  return Number.isFinite(date) ? date : fallback;
}
