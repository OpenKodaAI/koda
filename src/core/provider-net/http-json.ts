import type * as z from 'zod';
import { KodaError, type Clock } from '../kernel';
import type { SecretRedactor } from '../secrets';
import { readJson } from './body';
import { failureOf } from './error-map';
import type { CallPolicy, Funnel } from './funnel';

/** A JSON exchange through the funnel: vendor failures mapped and redacted, the body Zod-parsed. */

export interface JsonDeps {
  funnel: Funnel;
  redactor: Pick<SecretRedactor, 'redact'>;
  clock: Clock;
}

export interface JsonResult<T> {
  value: T;
  latencyMs: number;
  status: number;
}

const statuses = new WeakMap<object, number>();

/** The HTTP status of a vendor failure thrown by `requestJson` (the probe's 404 rule, L04 §5.5). */
export function httpStatusOf(error: unknown): number | undefined {
  return typeof error === 'object' && error !== null ? statuses.get(error) : undefined;
}

export async function requestJson<S extends z.ZodType>(
  deps: JsonDeps,
  request: {
    url: string;
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal | undefined;
  },
  policy: CallPolicy,
  schema: S,
): Promise<JsonResult<z.output<S>>> {
  const headers: Record<string, string> = { accept: 'application/json', ...request.headers };
  if (request.body !== undefined) headers['content-type'] = 'application/json';
  const { response, latencyMs } = await deps.funnel.send(
    {
      url: request.url,
      method: request.method ?? 'GET',
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: request.signal,
    },
    policy,
  );
  if (!response.ok) {
    const { error } = await failureOf(response, deps.redactor, deps.clock.now());
    statuses.set(error, response.status);
    throw error;
  }
  const parsed = schema.safeParse(await readJson(response));
  if (!parsed.success)
    throw new KodaError('provider.bad_response', { detail: 'listing does not match its schema' });
  return { value: parsed.data, latencyMs, status: response.status };
}
