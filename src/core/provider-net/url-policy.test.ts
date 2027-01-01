import { describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { classifyAddress, embeddedIPv4, parseIPv6 } from '@koda/contracts/security/ip';
import { addressAllowed, checkBaseUrl, cleartextKeyAllowed } from './url-policy';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof KodaError ? error.code : 'not-a-koda-error';
  }
}

describe('address classification (L03 §5.11, L04 §7)', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['::1', 'loopback'],
    ['10.1.2.3', 'private'],
    ['172.20.0.1', 'private'],
    ['192.168.1.5', 'private'],
    ['fd12::1', 'private'],
    ['100.64.0.1', 'cgnat'],
    ['100.127.255.254', 'cgnat'],
    ['169.254.1.1', 'link-local'],
    ['fe80::1', 'link-local'],
    ['fe80::1%eth0', 'link-local'],
    ['febf::1', 'link-local'],
    ['169.254.169.254', 'metadata'],
    ['169.254.170.2', 'metadata'],
    ['168.63.129.16', 'metadata'],
    ['100.100.100.200', 'metadata'],
    ['fd00:ec2::254', 'metadata'],
    ['0.0.0.0', 'unspecified'],
    ['0.1.2.3', 'unspecified'],
    ['::', 'unspecified'],
    ['224.0.0.1', 'special'],
    ['255.255.255.255', 'special'],
    ['198.18.0.1', 'special'],
    ['8.8.8.8', 'global'],
    ['2606:4700::1111', 'global'],
  ])('%s is %s', (address, cls) => {
    expect(classifyAddress(address)).toBe(cls);
  });

  it.each([
    ['::ffff:169.254.169.254', 'metadata'],
    ['::ffff:a9fe:a9fe', 'metadata'],
    ['[::ffff:169.254.169.254]', 'metadata'],
    ['::ffff:0.0.0.0', 'unspecified'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['::169.254.169.254', 'metadata'],
    ['64:ff9b::169.254.169.254', 'metadata'],
    ['64:ff9b::a9fe:1', 'link-local'],
    ['64:ff9b:1::a9fe:a9fe', 'metadata'],
    ['2002:a9fe:a9fe::1', 'metadata'],
    ['2001:0:0:0:0:0:5601:5601', 'metadata'], // Teredo: client 169.254.169.254 XOR 0xffff
    ['::ffff:8.8.8.8', 'global'],
  ])('embedded IPv4 %s is classified as %s', (address, cls) => {
    expect(classifyAddress(address)).toBe(cls);
  });

  it('parses only well-formed literals', () => {
    for (const bad of [
      '1.2.3',
      '1.2.3.256',
      '01.2.3.4.5',
      ':::1',
      '1::2::3',
      'g::1',
      'example.com',
    ])
      expect(classifyAddress(bad), bad).toBeUndefined();
    expect(parseIPv6('1:2:3:4:5:6:7:8')).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(embeddedIPv4(parseIPv6('2606:4700::1') ?? [])).toBeUndefined();
  });
});

describe('base URL policy (L04 §7, M2 breakdown §4.1 rule 5)', () => {
  it('L04 AC 23: a public http:// base URL with a key is refused; a LAN one is accepted', () => {
    expect(codeOf(() => checkBaseUrl('http://api.example.com/v1', { hasKey: true }))).toBe(
      'provider.insecure_url',
    );
    expect(codeOf(() => checkBaseUrl('http://8.8.8.8/v1', { hasKey: true }))).toBe(
      'provider.insecure_url',
    );
    const lan = checkBaseUrl('http://192.168.1.5:1234', { hasKey: true });
    expect(lan).toMatchObject({ url: 'http://192.168.1.5:1234', host: '192.168.1.5' });
    for (const ok of [
      'http://10.0.0.2:8080/v1/',
      'http://100.101.102.103:11434',
      'http://studio.local:1234/v1',
      'http://127.0.0.1:1234',
      'http://[::1]:11434',
      'http://localhost:1234',
    ])
      expect(
        codeOf(() => checkBaseUrl(ok, { hasKey: true })),
        ok,
      ).toBeUndefined();
    // Without a key nothing secret travels: a public http endpoint is the user's choice.
    expect(codeOf(() => checkBaseUrl('http://api.example.com/v1', { hasKey: false }))).toBe(
      undefined,
    );
    expect(checkBaseUrl('https://api.example.com/v1/', { hasKey: true }).url).toBe(
      'https://api.example.com/v1',
    );
  });

  it.each([
    'ftp://example.com',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/plain,hi',
    'ws://example.com',
    'not a url',
    '',
    'https://user:pass@api.example.com',
    'https://user@api.example.com',
    'https://api.example.com/#frag',
    `https://example.com/${'a'.repeat(2_100)}`,
  ])('hostile URL %s is invalid', (raw) => {
    expect(codeOf(() => checkBaseUrl(raw, { hasKey: false }))).toBe('provider.invalid_url');
  });

  it.each([
    'http://169.254.169.254/latest/meta-data',
    'https://169.254.169.254',
    'http://[fe80::1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[64:ff9b::169.254.169.254]/',
    'http://0.0.0.0:11434',
    'http://0/',
    'http://0x7f000001.0/', // not a valid IPv4 form: the parser refuses the URL
    'http://2852039166/', // 169.254.169.254 as one integer: the URL parser canonicalises it
    'http://0xA9.0xFE.0xA9.0xFE/',
    'http://169.254.169.254.nip.io.invalid@169.254.169.254/',
    'http://metadata.google.internal/computeMetadata/v1',
    'http://METADATA.google.internal./',
    'http://[fd00:ec2::254]/',
    'http://168.63.129.16/',
  ])('link-local, metadata and 0.0.0.0/8 are never allowed: %s', (raw) => {
    expect(codeOf(() => checkBaseUrl(raw, { hasKey: false }))).toBe('provider.invalid_url');
  });

  it('a translated IPv6 form of a local address is not local: no cleartext key, no discovery', () => {
    // NAT64, local NAT64, 6to4, Teredo and IPv4-compatible forms leave the machine through a
    // translator: the embedded address only ever denies (metadata, link-local), never allows.
    for (const address of [
      '64:ff9b::7f00:1',
      '64:ff9b::c0a8:105',
      '64:ff9b:1::a00:2',
      '2002:7f00:1::1',
      '2002:c0a8:105::1',
      '2001:0:0:0:0:0:80ff:fefe', // Teredo client 127.0.0.1
      '::127.0.0.1',
    ]) {
      expect(classifyAddress(address), address).toBe('special');
      expect(cleartextKeyAllowed(address), address).toBe(false);
      expect(addressAllowed(address, 'discovery'), address).toBe(false);
      expect(addressAllowed(address, 'compiled'), address).toBe(false);
    }
    expect(codeOf(() => checkBaseUrl('http://[64:ff9b::7f00:1]:8080', { hasKey: true }))).toBe(
      'provider.insecure_url',
    );
    expect(codeOf(() => checkBaseUrl('http://[2002:c0a8:105::1]/v1', { hasKey: true }))).toBe(
      'provider.insecure_url',
    );
    // A DNS64 answer for a vendor stays global; IPv4-mapped is the same host's IPv4 stack.
    expect(classifyAddress('64:ff9b::808:808')).toBe('global');
    expect(addressAllowed('64:ff9b::808:808', 'compiled')).toBe(true);
    expect(classifyAddress('::ffff:127.0.0.1')).toBe('loopback');
    expect(checkBaseUrl('http://[::ffff:7f00:1]:8080', { hasKey: true }).loopback).toBe(true);
    expect(checkBaseUrl('http://[fd12::1]:8080', { hasKey: true }).loopback).toBe(false);
    expect(checkBaseUrl('http://localhost:1234', { hasKey: false }).loopback).toBe(true);
  });

  it('applies the address rule per trust level at send time', () => {
    expect(addressAllowed('169.254.169.254', 'user')).toBe(false);
    expect(addressAllowed('::ffff:169.254.169.254', 'user')).toBe(false);
    expect(addressAllowed('0.0.0.0', 'user')).toBe(false);
    expect(addressAllowed('192.168.1.5', 'user')).toBe(true);
    expect(addressAllowed('192.168.1.5', 'compiled')).toBe(false);
    expect(addressAllowed('127.0.0.1', 'compiled')).toBe(false);
    expect(addressAllowed('8.8.8.8', 'compiled')).toBe(true);
    expect(addressAllowed('127.0.0.1', 'discovery')).toBe(true);
    expect(addressAllowed('::1', 'discovery')).toBe(true);
    expect(addressAllowed('192.168.1.5', 'discovery')).toBe(false);
    expect(addressAllowed('not-an-ip', 'user')).toBe(false);
    expect(cleartextKeyAllowed('192.168.1.5')).toBe(true);
    expect(cleartextKeyAllowed('8.8.8.8')).toBe(false);
  });
});
