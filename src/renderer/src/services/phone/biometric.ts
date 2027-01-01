import type { UserVerification, WebauthnRegistration } from '@koda/contracts/entities/remote';
import { fromBase64Url, toBase64Url } from './bytes';

/**
 * The person confirms on this phone (L24 §5.9). The browser asks for the face, the finger or the
 * code of the phone, and only the signature leaves it.
 */

type Bytes = Uint8Array<ArrayBuffer>;
/** ES256 of phones, EdDSA, RS256 of Windows Hello: what the Core reads. */
const ALGORITHMS = [-7, -8, -257];
const LABEL = 'koda-remote-webauthn';
const ID_LENGTH_AT = 53;

/** Whether this browser can do it at this address. */
export async function canConfirm(): Promise<boolean> {
  if (typeof PublicKeyCredential === 'undefined') return false;
  return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
}

/** Both ends compute it, so an answer for another connection is none here (R4751). */
export async function registrationChallenge(handshakeHash: Uint8Array): Promise<Bytes> {
  const label = new TextEncoder().encode(LABEL);
  const joined = new Uint8Array(label.length + handshakeHash.length);
  joined.set(label);
  joined.set(handshakeHash, label.length);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', joined));
}

/** The COSE key stands behind the id of the credential. `getPublicKey` has another form of it. */
function coseKey(data: Uint8Array): Uint8Array {
  const length = new DataView(data.buffer, data.byteOffset).getUint16(ID_LENGTH_AT);
  return data.slice(ID_LENGTH_AT + 2 + length);
}

/** Rejects when the person says no. */
export async function register(
  handshakeHash: Uint8Array,
  name: string,
): Promise<WebauthnRegistration> {
  const made = await navigator.credentials.create({
    publicKey: {
      challenge: await registrationChallenge(handshakeHash),
      rp: { id: location.hostname, name: 'Koda' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name, displayName: name },
      pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: 'public-key', alg })),
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
      attestation: 'none',
    },
  });
  const { rawId, response } = made as PublicKeyCredential;
  const answer = response as AuthenticatorAttestationResponse;
  return {
    credentialId: toBase64Url(rawId),
    publicKey: toBase64Url(coseKey(new Uint8Array(answer.getAuthenticatorData()))),
    clientDataJSON: toBase64Url(answer.clientDataJSON),
    attestationObject: toBase64Url(answer.attestationObject),
  };
}

/**
 * Signs one question of the Core. Rejects when the person says no. The id names the credential of
 * this place: all rooms of a relay are one site for the browser, and it need not remember any.
 */
export async function confirm(
  question: { challengeId: string; challenge: string },
  credentialId: string | undefined,
): Promise<UserVerification> {
  const id = credentialId === undefined ? undefined : fromBase64Url(credentialId);
  const named = id ? { allowCredentials: [{ type: 'public-key' as const, id }] } : {};
  const challenge = fromBase64Url(question.challenge);
  if (!challenge) throw new Error('challenge');
  const made = await navigator.credentials.get({
    publicKey: {
      ...{ challenge, rpId: location.hostname, userVerification: 'required' },
      ...named,
    },
  });
  const { rawId, response } = made as PublicKeyCredential;
  const answer = response as AuthenticatorAssertionResponse;
  return {
    challengeId: question.challengeId,
    assertion: {
      credentialId: toBase64Url(rawId),
      clientDataJSON: toBase64Url(answer.clientDataJSON),
      authenticatorData: toBase64Url(answer.authenticatorData),
      signature: toBase64Url(answer.signature),
    },
  };
}
