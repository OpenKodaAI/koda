import { describe, expect, it } from 'vitest';
import { isLoopback, sourceOf } from './source';

const none = { configured: false, value: undefined };
const says = (value: string | undefined) => ({ configured: true, value });

describe('L24 §5.7: the source of a connection', () => {
  it('is the peer, and nobody for a loopback peer', () => {
    expect(sourceOf('192.168.1.20', none)).toBe('192.168.1.20');
    expect(sourceOf('::ffff:192.168.1.20', none)).toBe('192.168.1.20');
    for (const peer of ['127.0.0.1', '127.8.9.1', '::1', '::ffff:127.0.0.1', undefined])
      expect(sourceOf(peer, none)).toBeNull();
    expect(isLoopback('::ffff:10.0.0.1')).toBe(false);
  });

  it('takes the 64 bits of an IPv6 network, and one name for all addresses of a link (R4787)', () => {
    expect(sourceOf('2001:db8:1:2:aaaa::1', none)).toBe('2001:db8:1:2::/64');
    expect(sourceOf('2001:0db8:0001:0002:1:2:3:4', none)).toBe('2001:db8:1:2::/64');
    expect(sourceOf('2001:db8::5', none)).toBe('2001:db8:0:0::/64');
    const of = (peer: string) => sourceOf(peer, none);
    expect(new Set(['fe80::a%en0', 'fe80::b%en0', 'febf:1::c%en0'].map(of)).size).toBe(1);
    expect(of('fe80::a%en1')).not.toBe(of('fe80::a%en0'));
    expect(of('fe80::a')).toBe(of('fe80::b'));
    expect(of('169.254.3.4')).toBe(of('::ffff:169.254.200.1'));
    expect(of('169.253.3.4')).toBe('169.253.3.4');
    // Whatever the tunnel says about a card is not about a card of this computer.
    expect(sourceOf('127.0.0.1', says('fe80::a%x'))).toBe(of('fe80::b'));
  });

  it('believes the header only from the tunnel on this machine', () => {
    expect(sourceOf('127.0.0.1', says('203.0.113.9'))).toBe('203.0.113.9');
    expect(sourceOf('192.168.1.20', says('203.0.113.9'))).toBe('192.168.1.20');
    expect(sourceOf('127.0.0.1', says(undefined))).toBeNull();
    expect(sourceOf('127.0.0.1', { configured: false, value: '203.0.113.9' })).toBeNull();
  });

  it('takes the last of a list, because the client can write the others', () => {
    expect(sourceOf('127.0.0.1', says('198.51.100.1, 203.0.113.9'))).toBe('203.0.113.9');
    expect(sourceOf('127.0.0.1', says('a b\u0000'))).toBe('invalid');
    expect(sourceOf('127.0.0.1', says('x'.repeat(65)))).toBe('invalid');
  });
});
