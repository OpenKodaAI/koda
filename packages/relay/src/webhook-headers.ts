import type { IncomingHttpHeaders } from 'node:http';
import { RELAY_LIMITS } from './protocol';

/**
 * What of a webhook's headers goes to the Core: the type, the agent, and what the schemes of L18
 * read to check a signature, a time and a repetition. A test of the Core compares the two.
 */
export const WEBHOOK_HEADERS: readonly string[] = [
  'content-type',
  'user-agent',
  'authorization',
  'koda-signature',
  'koda-delivery',
  'webhook-id',
  'webhook-timestamp',
  'webhook-signature',
  'x-hub-signature',
  'x-hub-signature-256',
  'x-github-delivery',
  'x-github-event',
  'x-gitlab-token',
  'x-gitlab-event',
  'x-gitlab-event-uuid',
  'stripe-signature',
  'linear-signature',
  'linear-delivery',
  'linear-event',
  'linear-timestamp',
  'x-slack-signature',
  'x-slack-request-timestamp',
  'sentry-hook-signature',
  'sentry-hook-timestamp',
  'sentry-hook-resource',
  'request-id',
  'x-atlassian-webhook-identifier',
  'x-request-uuid',
];

/** Null: together they are too large. */
export function webhookHeaders(all: IncomingHttpHeaders): Record<string, string> | null {
  const headers: Record<string, string> = {};
  let bytes = 0;
  for (const name of WEBHOOK_HEADERS) {
    const value = all[name];
    if (value === undefined) continue;
    const text = Array.isArray(value) ? value.join(', ') : value;
    headers[name] = text;
    bytes += name.length + text.length;
  }
  return bytes <= RELAY_LIMITS.ingressHeaderBytes ? headers : null;
}
