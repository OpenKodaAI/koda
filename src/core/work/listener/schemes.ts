import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { HookScheme } from '@koda/contracts/entities/automation-trigger';

/** Signatures of a webhook trigger over the raw bytes of its body (L18 §5.5, R4122). */

export const SIGNATURE_WINDOW_S = 300;
const DELIVERY_ID_MAX = 200;

export type Headers = Readonly<Record<string, string | undefined>>;
export type Verdict =
  /** `content`: what the signature covers, when it does not cover the id. The id alone can be made up. */
  | { ok: true; deliveryId: string; content?: string }
  /** The step of L18 §4.3 that refused it, with the answer. */
  | { ok: false; step: 5 | 6; status: 400 | 401 };

const unsigned: Verdict = { ok: false, step: 5, status: 401 };
const late: Verdict = { ok: false, step: 6, status: 401 };
const unnamed: Verdict = { ok: false, step: 6, status: 400 };

type Key = string | Uint8Array;
const hmac = (key: Key, prefix: string, body: Uint8Array) =>
  createHmac('sha256', key).update(prefix).update(body).digest();

function same(expected: Uint8Array, sent: string, encoding: 'hex' | 'base64'): boolean {
  const pattern = encoding === 'hex' ? /^[0-9a-f]{64}$/i : /^[A-Za-z0-9+/]{43}=$/;
  return pattern.test(sent) && timingSafeEqual(expected, Buffer.from(sent, encoding));
}

const onTime = (seconds: string, now: number) =>
  Math.abs(Math.floor(now / 1000) - Number(seconds)) <= SIGNATURE_WINDOW_S;
const named = (id: string | undefined): id is string =>
  id !== undefined && id.length <= DELIVERY_ID_MAX && /^[\x21-\x7e]+$/.test(id);

const KEY_MIN = 16;
/**
 * The secret of Standard Webhooks is base64 behind an optional prefix. Null for anything else: it
 * would decode to a short or empty key, and anybody can sign with that.
 */
function standardKey(secret: string): Buffer | null {
  const text = secret.replace(/^whsec_/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const key = Buffer.from(text, 'base64');
  return key.length >= KEY_MIN ? key : null;
}

const SCHEMES: Readonly<
  Record<HookScheme, (headers: Headers, body: Uint8Array, secret: string, now: number) => Verdict>
> = {
  koda(headers, body, secret, now) {
    const parts = (headers['koda-signature'] ?? '').split(',').map((part) => part.trim());
    const time = parts.find((part) => /^t=\d{1,12}$/.test(part))?.slice(2);
    if (time === undefined) return unsigned;
    const expected = hmac(secret, `${time}.`, body);
    if (!parts.some((part) => part.startsWith('v1=') && same(expected, part.slice(3), 'hex')))
      return unsigned;
    if (!onTime(time, now)) return late;
    const content = createHash('sha256').update(`${time}.`).update(body).digest('hex');
    const id = headers['koda-delivery'] ?? content;
    return named(id) ? { ok: true, deliveryId: id, content } : unnamed;
  },
  standard(headers, body, secret, now) {
    const id = headers['webhook-id'];
    const time = headers['webhook-timestamp'];
    // The id is part of the signed text, so a request without one cannot be checked at all.
    if (!named(id)) return unnamed;
    if (time === undefined || !/^\d{1,12}$/.test(time)) return unsigned;
    const key = standardKey(secret);
    if (key === null) return unsigned;
    const expected = hmac(key, `${id}.${time}.`, body);
    const sent = (headers['webhook-signature'] ?? '').split(' ');
    if (!sent.some((part) => part.startsWith('v1,') && same(expected, part.slice(3), 'base64')))
      return unsigned;
    return onTime(time, now) ? { ok: true, deliveryId: id } : late;
  },
  github(headers, body, secret) {
    const sent = /^sha256=(.+)$/.exec(headers['x-hub-signature-256'] ?? '')?.[1];
    if (sent === undefined || !same(hmac(secret, '', body), sent, 'hex')) return unsigned;
    const id = headers['x-github-delivery'];
    return named(id) ? { ok: true, deliveryId: id } : unnamed;
  },
};

export function verifyHook(
  scheme: HookScheme,
  request: { headers: Headers; body: Uint8Array },
  secret: string,
  now: number,
): Verdict {
  return SCHEMES[scheme](request.headers, request.body, secret, now);
}

/** The headers of a delivery that Koda sends to itself (R4112). */
export function signHook(
  scheme: HookScheme,
  { body, deliveryId, now }: { body: string; deliveryId: string; now: number },
  secret: string,
): Record<string, string> {
  const bytes = Buffer.from(body);
  const time = String(Math.floor(now / 1000));
  const sign = (key: Key, prefix: string, encoding: 'hex' | 'base64') =>
    hmac(key, prefix, bytes).toString(encoding);
  switch (scheme) {
    case 'koda':
      return {
        'koda-signature': `t=${time},v1=${sign(secret, `${time}.`, 'hex')}`,
        'koda-delivery': deliveryId,
      };
    case 'standard':
      return {
        'webhook-id': deliveryId,
        'webhook-timestamp': time,
        'webhook-signature': `v1,${sign(standardKey(secret) ?? '', `${deliveryId}.${time}.`, 'base64')}`,
      };
    case 'github':
      return {
        'x-hub-signature-256': `sha256=${sign(secret, '', 'hex')}`,
        'x-github-delivery': deliveryId,
      };
  }
}
