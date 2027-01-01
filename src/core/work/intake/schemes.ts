import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as z from 'zod';
import type { SubscriptionScheme } from '@koda/contracts/entities/event-sources';
import { verifyHook } from '../listener';
import { createGoogleTokens, type KeySet } from './google-jwt';

/** The signature of each vendor over the raw bytes of a delivery (L18 §5.5). */

export type Headers = Readonly<Record<string, string | undefined>>;

export type Verdict =
  | { ok: true; deliveryId: string }
  /** Slack asks for its own challenge back when an address is saved. */
  | { ok: true; challenge: string }
  | { ok: false; status: 400 | 401 };

export interface SignedRequest {
  headers: Headers;
  body: Uint8Array;
  secret: string;
  now: number;
  /** The address the vendor posts to, for a scheme that signs it. */
  url: string;
}
type Scheme = (request: SignedRequest) => Verdict | Promise<Verdict>;

const WINDOW_S = 300;
const LINEAR_WINDOW_MS = 60_000;
const unsigned: Verdict = { ok: false, status: 401 };
const unnamed: Verdict = { ok: false, status: 400 };

const sign = (secret: string, prefix: string, body: Uint8Array) =>
  createHmac('sha256', secret).update(prefix).update(body).digest();

function same(expected: Uint8Array, sent: string | undefined): boolean {
  return (
    sent !== undefined &&
    /^[0-9a-f]{64}$/i.test(sent) &&
    timingSafeEqual(expected, Buffer.from(sent, 'hex'))
  );
}

/** Compares digests, so neither the length nor the first difference shows in the time it takes. */
export function sameText(expected: string, sent: string | undefined): boolean {
  if (sent === undefined || expected === '') return false;
  const digest = (text: string) => createHmac('sha256', 'compare').update(text).digest();
  return timingSafeEqual(digest(expected), digest(sent));
}

const after = (text: string | undefined, prefix: string) =>
  text?.startsWith(prefix) ? text.slice(prefix.length) : undefined;

const onTime = (seconds: string, now: number) =>
  /^\d{1,12}$/.test(seconds) && Math.abs(Math.floor(now / 1_000) - Number(seconds)) <= WINDOW_S;

function named(id: unknown): Verdict {
  return typeof id === 'string' && /^[\x21-\x7e]{1,200}$/.test(id)
    ? { ok: true, deliveryId: id }
    : unnamed;
}

/** Read only after the signature holds: the time or the id is inside the signed body. */
function read<T>(schema: z.ZodType<T>, body: Uint8Array): T | undefined {
  try {
    return schema.safeParse(JSON.parse(Buffer.from(body).toString('utf8'))).data;
  } catch {
    return undefined;
  }
}

const LinearBody = z.looseObject({ webhookTimestamp: z.number() });
const StripeBody = z.looseObject({ id: z.string() });
const SlackBody = z.union([
  z.looseObject({ type: z.literal('url_verification'), challenge: z.string().min(1).max(512) }),
  z.looseObject({ event_id: z.string() }),
]);

/** `sha256=<hex>` over the body, as Jira and Bitbucket send it. */
const hub =
  (id: string): Scheme =>
  ({ headers, body, secret }) =>
    same(sign(secret, '', body), after(headers['x-hub-signature'], 'sha256='))
      ? named(headers[id])
      : unsigned;

export function createSchemes(deps: { googleKeys: () => Promise<KeySet>; now(): number }) {
  const google = createGoogleTokens(deps);

  const schemes: Partial<Record<SubscriptionScheme, Scheme>> = {
    github({ headers, body, secret, now }) {
      const verdict = verifyHook('github', { headers, body }, secret, now);
      return verdict.ok ? verdict : { ok: false, status: verdict.status };
    },
    gitlab: ({ headers, secret }) =>
      sameText(secret, headers['x-gitlab-token'])
        ? named(headers['x-gitlab-event-uuid'])
        : unsigned,
    stripe({ headers, body, secret, now }) {
      const parts = (headers['stripe-signature'] ?? '').split(',').map((part) => part.trim());
      const time = parts.find((part) => /^t=\d{1,12}$/.test(part))?.slice(2);
      if (time === undefined) return unsigned;
      const expected = sign(secret, `${time}.`, body);
      if (!parts.some((part) => same(expected, after(part, 'v1=')))) return unsigned;
      return onTime(time, now) ? named(read(StripeBody, body)?.id) : unsigned;
    },
    linear({ headers, body, secret, now }) {
      if (!same(sign(secret, '', body), headers['linear-signature'])) return unsigned;
      const at = read(LinearBody, body)?.webhookTimestamp;
      if (at === undefined || Math.abs(now - at) > LINEAR_WINDOW_MS) return unsigned;
      return named(headers['linear-delivery']);
    },
    slack({ headers, body, secret, now }) {
      const time = headers['x-slack-request-timestamp'] ?? '';
      const expected = sign(secret, `v0:${time}:`, body);
      if (!same(expected, after(headers['x-slack-signature'], 'v0='))) return unsigned;
      if (!onTime(time, now)) return unsigned;
      const parsed = read(SlackBody, body);
      if (!parsed) return unnamed;
      return 'challenge' in parsed && typeof parsed.challenge === 'string'
        ? { ok: true, challenge: parsed.challenge }
        : named(parsed['event_id']);
    },
    sentry: ({ headers, body, secret }) =>
      same(sign(secret, '', body), headers['sentry-hook-signature'])
        ? named(headers['request-id'])
        : unsigned,
    jira: hub('x-atlassian-webhook-identifier'),
    bitbucket: hub('x-request-uuid'),
    // The signed bytes hold no time and no id of the delivery, so their digest names it.
    whatsapp: ({ headers, body, secret }) =>
      same(sign(secret, '', body), after(headers['x-hub-signature-256'], 'sha256='))
        ? named(createHash('sha256').update(body).digest('hex'))
        : unsigned,
    'gmail-pubsub': async ({ headers, body, secret, url }) =>
      (await google.verify(headers['authorization'], { audience: url, email: secret }))
        ? named(
            read(z.looseObject({ message: z.looseObject({ messageId: z.string() }) }), body)
              ?.message.messageId,
          )
        : unsigned,
  };

  return {
    has: (scheme: SubscriptionScheme) => schemes[scheme] !== undefined,
    verify(scheme: SubscriptionScheme, request: SignedRequest): Promise<Verdict> {
      const check = schemes[scheme];
      return Promise.resolve(check ? check(request) : unsigned);
    },
  };
}

export type Schemes = ReturnType<typeof createSchemes>;
