import {
  X509Certificate,
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
  sign,
} from 'node:crypto';
import { promisify } from 'node:util';
import * as z from 'zod';
import { KodaError, toIso } from '../kernel';
import { bits, der, explicit, flag, integer, octets, oid, sequence, time } from './der';

/**
 * The certificate of the `lan` reach (L24 §5.2): a P-256 key that signs itself, valid 397 days, with
 * `<hostname>.local` as the only name. An address of the network is never in it, so a move to another
 * network changes nothing.
 */

const DAY_MS = 86_400_000;
export const CERTIFICATE_DAYS = 397;
export const RENEW_BEFORE_MS = 30 * DAY_MS;
/** A phone whose clock is a little behind accepts a new certificate all the same. */
const CLOCK_SKEW_MS = 3_600_000;

const ECDSA_SHA256 = sequence(oid('1.2.840.10045.4.3.2'));
const COMMON_NAME = '2.5.4.3';

/** What the vault keeps. The key never leaves the Core. */
const StoredSchema = z.strictObject({ key: z.string().min(1), cert: z.string().min(1) });

export interface ServerCertificate {
  readonly key: string;
  readonly cert: string;
  readonly name: string;
  readonly fingerprint: string;
  readonly startsAt: number;
  readonly expiresAt: number;
}

const extension = (id: string, critical: boolean, value: Uint8Array) =>
  sequence(oid(id), ...(critical ? [flag(true)] : []), octets(value));

const nameOf = (common: string) =>
  sequence(der(0x31, sequence(oid(COMMON_NAME), der(0x0c, Buffer.from(common)))));

const makeKey = promisify(generateKeyPair);

export async function makeCertificate(
  name: string,
  now: number,
  random: (bytes: number) => Uint8Array,
): Promise<ServerCertificate> {
  const { privateKey, publicKey } = await makeKey('ec', { namedCurve: 'P-256' });
  const serial = Uint8Array.from(random(16));
  // Positive, and never zero (RFC 5280 §4.1.2.2).
  serial[0] = ((serial[0] ?? 0) & 0x7f) | 0x40;
  const from = now - CLOCK_SKEW_MS;
  const common = nameOf('Koda');
  const body = sequence(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    ECDSA_SHA256,
    common,
    sequence(time(toIso(from)), time(toIso(from + CERTIFICATE_DAYS * DAY_MS))),
    common,
    publicKey.export({ type: 'spki', format: 'der' }),
    explicit(
      3,
      sequence(
        extension('2.5.29.19', true, sequence()),
        // digitalSignature, with seven unused bits.
        extension('2.5.29.15', true, der(0x03, Buffer.from([7, 0x80]))),
        extension('2.5.29.37', false, sequence(oid('1.3.6.1.5.5.7.3.1'))),
        extension('2.5.29.17', false, sequence(der(0x82, Buffer.from(name, 'ascii')))),
      ),
    ),
  );
  const signature = sign('sha256', body, privateKey);
  const bytes = sequence(body, ECDSA_SHA256, bits(signature));
  const lines = bytes.toString('base64').replace(/.{64}(?=.)/g, '$&\n');
  return read(
    privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`,
  );
}

function read(key: string, cert: string): ServerCertificate {
  const parsed = new X509Certificate(cert);
  if (!parsed.checkPrivateKey(createPrivateKey(key)) || !parsed.verify(createPublicKey(key)))
    throw new KodaError('core.internal', { detail: 'certificate key' });
  const name = /^DNS:([a-z0-9.-]+)$/.exec(parsed.subjectAltName ?? '')?.[1];
  if (name === undefined) throw new KodaError('core.internal', { detail: 'certificate name' });
  return {
    key,
    cert,
    name,
    fingerprint: parsed.fingerprint256,
    startsAt: Date.parse(parsed.validFrom),
    expiresAt: Date.parse(parsed.validTo),
  };
}

export const storedForm = ({ key, cert }: ServerCertificate): string =>
  JSON.stringify({ key, cert });

/** Undefined when the stored text is not a certificate of Koda: the caller makes another one. */
export function readStored(text: string): ServerCertificate | undefined {
  try {
    const { key, cert } = StoredSchema.parse(JSON.parse(text));
    return read(key, cert);
  } catch {
    return undefined;
  }
}

/**
 * For another name or in its last 30 days it is made again. Also when its time did not begin: the
 * clock of this computer was ahead when it was made, and every phone would refuse it (R4791).
 */
export const needsRenewal = (current: ServerCertificate, name: string, now: number): boolean =>
  current.name !== name || now < current.startsAt || now >= current.expiresAt - RENEW_BEFORE_MS;
