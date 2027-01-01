import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { providersHarness } from './test-harness';
import { checkBaseUrl as policy } from '../provider-net';

/** The one policy the module stores URLs with (provider-net's, through the net port). */
const checkBaseUrl = (raw: string) => policy(raw, { hasKey: false });
const assertKeyAllowed = (raw: string) => policy(raw, { hasKey: true });

const LOCAL = { principal: 'local-desktop' as const };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    if (error instanceof KodaError) return error.code;
    throw error;
  }
}

describe('base URL checks (L04 §7, breakdown §4.1 rule 4)', () => {
  it('L04 AC 23: a key is refused for public http and accepted for a private address', () => {
    expect(codeOf(() => assertKeyAllowed('http://api.example.com/v1'))).toBe(
      'provider.insecure_url',
    );
    expect(codeOf(() => assertKeyAllowed('http://8.8.8.8:1234'))).toBe('provider.insecure_url');
    expect(codeOf(() => assertKeyAllowed('http://192.168.1.5:1234'))).toBeUndefined();
    expect(codeOf(() => assertKeyAllowed('https://api.example.com/v1'))).toBeUndefined();
    for (const ok of ['http://127.0.0.1:11434', 'http://[::1]:1234', 'http://box.local:8080']) {
      expect(codeOf(() => assertKeyAllowed(ok))).toBeUndefined();
    }
    for (const ok of ['http://10.0.0.2', 'http://172.20.1.1', 'http://100.64.0.9']) {
      expect(codeOf(() => assertKeyAllowed(ok))).toBeUndefined();
    }
  });

  it('never accepts link-local, metadata, 0.0.0.0/8 or their IPv4-mapped and NAT64 forms', () => {
    const never = [
      'http://169.254.169.254/latest',
      'http://2852039166/',
      'http://0.0.0.0:80',
      'http://[fe80::1]:80',
      'http://[::ffff:169.254.169.254]/',
      'http://[64:ff9b::a9fe:a9fe]/',
      'http://[::]/',
      'http://metadata.google.internal/',
      'http://100.100.100.200/',
      'http://168.63.129.16/',
      'http://[fd00:ec2::254]/',
    ];
    for (const url of never) {
      expect(
        codeOf(() => checkBaseUrl(url)),
        url,
      ).toBe('provider.invalid_url');
    }
    expect(checkBaseUrl('http://[::ffff:7f00:1]').loopback).toBe(true);
  });

  it('refuses userinfo, other schemes, queries and fragments; strips a trailing slash', () => {
    for (const url of [
      'http://user:pass@127.0.0.1/',
      'ftp://127.0.0.1/',
      'file:///etc/passwd',
      'http://127.0.0.1/?a=1',
      'http://127.0.0.1/#x',
      'not a url',
    ]) {
      expect(
        codeOf(() => checkBaseUrl(url)),
        url,
      ).toBe('provider.invalid_url');
    }
    expect(checkBaseUrl('https://api.example.com/v1/').url).toBe('https://api.example.com/v1');
  });
});

describe('custom connections (L04 §3, §5.1)', () => {
  let db: MigratedTestDb;
  let h: ReturnType<typeof providersHarness>;
  beforeEach(() => {
    db = migratedTestDb();
    h = providersHarness(db);
  });
  afterEach(() => db.close());

  it('L04 AC 23: a key on a public http custom URL is refused at addCredential and updateConnection', () => {
    const f = h.providers.facade;
    const pub = f.addConnection(
      { kind: 'custom', name: 'Pub', baseUrl: 'http://api.example.com/v1' },
      LOCAL,
    ).value;
    const form = h.vault.form('sk-custom-0123456789');
    expect(
      codeOf(() =>
        f.addCredential(
          { connectionId: pub.id, kind: 'api-key', label: 'K', secretFormId: form },
          LOCAL,
        ),
      ),
    ).toBe('provider.insecure_url');

    const lan = f.addConnection(
      { kind: 'custom', name: 'Lan', baseUrl: 'http://192.168.1.5:1234' },
      LOCAL,
    ).value;
    f.addCredential(
      { connectionId: lan.id, kind: 'api-key', label: 'K', secretFormId: form },
      LOCAL,
    );
    expect(
      codeOf(() => f.updateConnection({ id: lan.id, baseUrl: 'http://api.example.com' }, LOCAL)),
    ).toBe('provider.insecure_url');
    expect(
      codeOf(() =>
        f.addConnection({ kind: 'custom', name: 'Meta', baseUrl: 'http://169.254.169.254' }, LOCAL),
      ),
    ).toBe('provider.invalid_url');
    expect(codeOf(() => f.addConnection({ kind: 'acp', name: 'Acp' }, LOCAL))).toBe(
      'provider.subscription_unsupported',
    );
  });

  it('stores exactly what provider-net will call: one URL policy (L04 §7)', () => {
    const f = h.providers.facade;
    const refused = [
      'http://[::a9fe:a9fe]/',
      'http://[64:ff9b:1::a9fe:a9fe]/',
      'http://[2002:a9fe:a9fe::]/',
      'http://192.0.0.192/',
      'http://metadata.goog/',
      'http://instance-data.ec2.internal/',
    ];
    refused.forEach((baseUrl, i) => {
      expect(
        codeOf(() => f.addConnection({ kind: 'custom', name: `R${i}`, baseUrl }, LOCAL)),
        baseUrl,
      ).toBe('provider.invalid_url');
    });
    // An IPv6 ULA is private (like RFC 1918): a key over http is accepted there.
    const ula = f.addConnection(
      { kind: 'custom', name: 'Ula', baseUrl: 'http://[fd12::1]:8080/v1' },
      LOCAL,
    ).value;
    expect(
      codeOf(() =>
        f.addCredential(
          {
            connectionId: ula.id,
            kind: 'api-key',
            label: 'K',
            secretFormId: h.vault.form('sk-ula-0123456789'),
          },
          LOCAL,
        ),
      ),
    ).toBeUndefined();
    // A NAT64 form of loopback is not local: no key over http.
    const nat = f.addConnection(
      { kind: 'custom', name: 'Nat', baseUrl: 'http://[64:ff9b::7f00:1]:8080' },
      LOCAL,
    ).value;
    expect(
      codeOf(() =>
        f.addCredential(
          {
            connectionId: nat.id,
            kind: 'api-key',
            label: 'K',
            secretFormId: h.vault.form('sk-nat-0123456789'),
          },
          LOCAL,
        ),
      ),
    ).toBe('provider.insecure_url');
  });
});
