import { repository } from '../../../package.json';
import { createECDH, createPrivateKey, sign, type KeyObject } from 'node:crypto';

/** The key that tells a push service who sends (RFC 8292). The public part goes to each device. */

const CURVE = 'prime256v1';
const LIFETIME_S = 12 * 60 * 60;
/** Where a push service may complain (the address of the About screen). It names no person. */
const CONTACT = repository.url.replace(/\.git$/, '');

export interface VapidKey {
  /** 65 bytes, base64url. */
  readonly publicKey: string;
  /** The `Authorization` header for a push service. */
  authorization(endpoint: string, now: number): string;
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** `secret`: 32 bytes. */
export function vapidKey(secret: Uint8Array): VapidKey {
  const ecdh = createECDH(CURVE);
  ecdh.setPrivateKey(secret);
  const point = ecdh.getPublicKey();
  const part = (from: number) => point.subarray(from, from + 32).toString('base64url');
  const key: KeyObject = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: Buffer.from(secret).toString('base64url'),
      x: part(1),
      y: part(33),
    },
  });
  const publicKey = point.toString('base64url');
  return {
    publicKey,
    authorization(endpoint, now) {
      const claims = {
        aud: new URL(endpoint).origin,
        exp: Math.floor(now / 1_000) + LIFETIME_S,
        sub: CONTACT,
      };
      const text = `${json({ typ: 'JWT', alg: 'ES256' })}.${json(claims)}`;
      const signature = sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' });
      return `vapid t=${text}.${signature.toString('base64url')}, k=${publicKey}`;
    },
  };
}
