import type { IncomingMessage } from 'node:http';
import { KodaError, type Clock } from '../../kernel';
import { toResponse } from '../body';
import type { ConsumerPolicy } from './consumers';

export interface GuardedResponse {
  /** The final URL after redirects. */
  url: string;
  status: number;
  headers: Headers;
  /** Media type without parameters, lower case; `null` when absent. */
  contentType: string | null;
  body: Uint8Array;
  notModified: boolean;
  /** Reached through the `web-fetch` loopback exception (does not taint, L08 §5.5). */
  loopback: boolean;
}

/**
 * A fixed class for a media type that is put in an error (adv-m3 tools #6): the remote
 * `Content-Type` is attacker-chosen text, so it never reaches an error detail or param — only
 * one of these words does.
 */
export function contentClass(type: string | null): string {
  if (type === null || type === '') return 'unknown';
  const top = /^([a-z]+)\/[a-z0-9.+-]+$/.exec(type)?.[1];
  switch (top) {
    case 'image':
    case 'audio':
    case 'video':
    case 'font':
    case 'text':
      return top;
    case 'application':
      if (type === 'application/pdf') return 'pdf';
      return /zip|tar|gzip|compress|7z|rar/.test(type) ? 'archive' : 'binary';
    default:
      return 'unknown';
  }
}

function mediaType(headers: Headers): string | null {
  const raw = headers.get('content-type');
  if (raw === null) return null;
  return raw.split(';')[0]?.trim().toLowerCase() || null;
}

export async function readGuardedResponse(
  res: IncomingMessage,
  input: {
    url: URL;
    loopback: boolean;
    policy: ConsumerPolicy;
    deadline: number;
    maxBytes: number;
    clock: Clock;
    signal: AbortSignal | undefined;
  },
): Promise<GuardedResponse> {
  const { url, loopback, policy, deadline, maxBytes, clock, signal } = input;
  const status = res.statusCode ?? 0;
  const response = toResponse(
    res,
    {
      maxBytes,
      idleMs: Math.max(0, deadline - clock.now()),
      deadline,
      signal,
    },
    clock,
    () => undefined,
  );
  const type = mediaType(response.headers);
  // Every 2xx with a body is checked, not only 200 (adv-m3 tools #20).
  if (policy.contentTypes !== null && status >= 200 && status < 300 && status !== 204) {
    if (type === null || !policy.contentTypes.includes(type)) {
      await response.body?.cancel();
      throw new KodaError('tool.unsupported_content', { detail: contentClass(type) });
    }
  }
  const body = new Uint8Array(await response.arrayBuffer());
  return {
    url: url.href,
    status,
    headers: response.headers,
    contentType: type,
    body,
    notModified: status === 304,
    loopback,
  };
}
