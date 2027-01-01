import { X509Certificate, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../kernel';
import { makeCertificate, needsRenewal, readStored, storedForm } from './certificate';
import { integer, oid, time } from './der';
import { certificateFor } from './keys';
import { memorySecrets } from './testing-server';

const NOW = Date.UTC(2026, 11, 29, 12);
const DAY = 86_400_000;
const make = (now = NOW) => makeCertificate('desk.local', now, randomBytes);

describe('the certificate of the local network', () => {
  it('is a P-256 leaf of 397 days with one name and no address', async () => {
    const made = await make();
    const cert = new X509Certificate(made.cert);
    expect(cert.subjectAltName).toBe('DNS:desk.local');
    expect(cert.ca).toBe(false);
    expect(cert.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']);
    expect(cert.publicKey.asymmetricKeyDetails).toEqual({ namedCurve: 'prime256v1' });
    expect(Date.parse(cert.validTo) - Date.parse(cert.validFrom)).toBe(397 * DAY);
    expect(Date.parse(cert.validFrom)).toBeLessThan(NOW);
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.checkHost('desk.local')).toBe('desk.local');
    expect(cert.checkHost('other.local')).toBeUndefined();
    expect(cert.checkIP('127.0.0.1')).toBeUndefined();
    expect(made.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it('comes back from the vault as it was, and anything else is no certificate', async () => {
    const [made, other] = await Promise.all([make(), make()]);
    expect(readStored(storedForm(made))).toEqual(made);
    expect(other.fingerprint).not.toBe(made.fingerprint);
    for (const text of [
      '',
      '{}',
      JSON.stringify({ key: made.key, cert: other.cert }),
      JSON.stringify({ key: 'x', cert: made.cert }),
    ])
      expect(readStored(text)).toBeUndefined();
  });

  it('is made again in its last 30 days and for another name', async () => {
    const made = await make();
    expect(needsRenewal(made, 'desk.local', NOW)).toBe(false);
    expect(needsRenewal(made, 'desk.local', made.expiresAt - 30 * DAY - 1)).toBe(false);
    expect(needsRenewal(made, 'desk.local', made.expiresAt - 30 * DAY)).toBe(true);
    expect(needsRenewal(made, 'new.local', NOW)).toBe(true);
  });

  it('R4791: is made again when the clock was ahead as it was made', async () => {
    const made = await make(Date.UTC(2031, 0, 1));
    expect(needsRenewal(made, 'desk.local', NOW)).toBe(true);
    const secrets = memorySecrets();
    await secrets.write('tls_key', storedForm(made));
    const at = { secrets, random: randomBytes, clock: new FakeClock(NOW) };
    const next = await certificateFor('desk.local', at);
    const { validFrom, validTo } = new X509Certificate(next.cert);
    expect(Date.parse(validFrom)).toBeLessThan(NOW);
    expect(Date.parse(validTo)).toBeGreaterThan(NOW);
    expect((await certificateFor('desk.local', at)).fingerprint).toBe(next.fingerprint);
    // The hour that a certificate begins earlier is there for a clock that is a little off.
    expect(needsRenewal(next, 'desk.local', NOW - 3_600_000)).toBe(false);
    expect(needsRenewal(next, 'desk.local', NOW - 3_600_001)).toBe(true);
  });

  it('writes numbers, names and times as DER asks', () => {
    expect(integer(Buffer.from([0, 0, 0x80])).toString('hex')).toBe('02020080');
    expect(integer(Buffer.from([0])).toString('hex')).toBe('020100');
    expect(oid('1.2.840.10045.4.3.2').toString('hex')).toBe('06082a8648ce3d040302');
    expect(time('2049-12-31T23:59:59.000Z').subarray(2).toString()).toBe('491231235959Z');
    expect(time('2050-01-01T00:00:00.000Z').subarray(2).toString()).toBe('20500101000000Z');
  });
});
