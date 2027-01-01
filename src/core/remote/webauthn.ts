import { createHash, timingSafeEqual } from 'node:crypto';
import * as z from 'zod';
import type { WebauthnAssertion, WebauthnRegistration } from '@koda/contracts/entities/remote';
import { KodaError } from '../kernel';
import { readCbor, readWholeMap } from './cbor';
import { credentialKey } from './cose';

/**
 * WebAuthn Level 3, §7.1 and §7.2, for one relying party: the origin that the device stands on.
 * Attestation is `none`: Koda cannot know which authenticator it is (L24 §7).
 */

export interface Credential {
  readonly id: Uint8Array;
  /** COSE. */
  readonly publicKey: Uint8Array;
  readonly signCount: number;
}
/** What an answer of the authenticator must be about. */
export interface Expected {
  readonly origin: string;
  /** base64url. */
  readonly challenge: string;
}

const UP = 0x01;
const UV = 0x04;
const BE = 0x08;
const BS = 0x10;
const AT = 0x40;
const ED = 0x80;
const FIXED_BYTES = 37;

const refused = (detail: string) => new KodaError('remote.webauthn_invalid', { detail });
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest();
const bytesOf = (text: string) => Uint8Array.from(Buffer.from(text, 'base64url'));
export const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && timingSafeEqual(a, b);

/** Fields that a later version of the specification adds are allowed (§5.8.1). */
const ClientData = z.object({
  type: z.string().max(64),
  challenge: z.string().max(256),
  origin: z.string().max(2_048),
  crossOrigin: z.boolean().optional(),
  topOrigin: z.string().optional(),
});

function checkClient(
  json: Uint8Array,
  type: 'webauthn.create' | 'webauthn.get',
  expected: Expected,
) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch {
    throw refused('client data');
  }
  const { success, data } = ClientData.safeParse(parsed);
  if (!success) throw refused('client data');
  if (data.type !== type) throw refused('type');
  // At a relay the origin of the pairing has the path of a room, and the browser knows no path.
  if (data.origin !== new URL(expected.origin).origin) throw refused('origin');
  // The app is never inside another page.
  if (data.crossOrigin === true || data.topOrigin !== undefined) throw refused('frame');
  if (!sameBytes(Buffer.from(data.challenge), Buffer.from(expected.challenge)))
    throw refused('challenge');
}

/** The checks that both ceremonies share. The person was there and was recognised. */
function readAuthenticator(data: Uint8Array, origin: string) {
  if (data.length < FIXED_BYTES) throw refused('authenticator data');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const flags = view.getUint8(32);
  if (!sameBytes(data.subarray(0, 32), sha256(new URL(origin).hostname))) throw refused('rp id');
  if ((flags & UP) === 0 || (flags & UV) === 0) throw refused('user verification');
  if ((flags & BS) !== 0 && (flags & BE) === 0) throw refused('backup flags');
  return { flags, signCount: view.getUint32(33), view };
}
/** Nothing may stand after the parts that the flags name. */
function checkEnd(data: Uint8Array, flags: number, from: number): void {
  let at = from;
  if ((flags & ED) !== 0) {
    const extensions = readCbor(data, at);
    if (!(extensions.value instanceof Map)) throw refused('extensions');
    at = extensions.end;
  }
  if (at !== data.length) throw refused('authenticator data');
}

export function readRegistration(input: WebauthnRegistration, expected: Expected): Credential {
  checkClient(bytesOf(input.clientDataJSON), 'webauthn.create', expected);
  const data = readWholeMap(bytesOf(input.attestationObject)).get('authData');
  if (!(data instanceof Uint8Array)) throw refused('attestation');
  const { flags, signCount, view } = readAuthenticator(data, expected.origin);
  if ((flags & AT) === 0 || data.length < FIXED_BYTES + 18) throw refused('no credential');
  const idFrom = FIXED_BYTES + 18;
  const keyFrom = idFrom + view.getUint16(FIXED_BYTES + 16);
  const id = data.slice(idFrom, keyFrom);
  if (id.length === 0 || id.length > 1_023 || keyFrom >= data.length) throw refused('credential');
  const { end } = readCbor(data, keyFrom);
  checkEnd(data, flags, end);
  const publicKey = data.slice(keyFrom, end);
  if (!sameBytes(id, bytesOf(input.credentialId))) throw refused('credential');
  if (!sameBytes(publicKey, bytesOf(input.publicKey))) throw refused('key');
  credentialKey(publicKey);
  return { id, publicKey, signCount };
}

/** The new count of the authenticator, or a refusal. */
export function checkAssertion(
  input: WebauthnAssertion,
  credential: Credential,
  expected: Expected,
): number {
  if (!sameBytes(bytesOf(input.credentialId), credential.id)) throw refused('credential');
  const client = bytesOf(input.clientDataJSON);
  checkClient(client, 'webauthn.get', expected);
  const data = bytesOf(input.authenticatorData);
  const { flags, signCount } = readAuthenticator(data, expected.origin);
  if ((flags & AT) !== 0) throw refused('authenticator data');
  checkEnd(data, flags, FIXED_BYTES);
  const signed = Buffer.concat([data, sha256(client)]);
  if (!credentialKey(credential.publicKey).verify(signed, bytesOf(input.signature)))
    throw refused('signature');
  // A synced passkey never counts. One that counts and does not move on has a twin.
  if ((signCount !== 0 || credential.signCount !== 0) && signCount <= credential.signCount)
    throw refused('count');
  return signCount;
}
