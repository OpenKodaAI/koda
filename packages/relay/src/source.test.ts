import { expect, it } from 'vitest';
import { isLoopback, sourceOf } from './source';

it('names an address, a network of IPv6, and the word of the proxy', () => {
  expect(sourceOf('::ffff:192.0.2.7', undefined, false)).toBe('192.0.2.7');
  const network = sourceOf('2001:db8:0:1::5', undefined, false);
  expect(sourceOf('2001:0db8:0:1:9:9:9:9', undefined, false)).toBe(network);
  expect(sourceOf('2001:db8:0:2::5', undefined, false)).not.toBe(network);
  expect(sourceOf('127.0.0.1', '198.51.100.1, 192.0.2.7', true)).toBe('192.0.2.7');
  // Without a proxy the header is the word of a stranger.
  expect(sourceOf('192.0.2.9', '192.0.2.7', false)).toBe('192.0.2.9');
  expect(sourceOf('127.0.0.1', 'sekret', true)).toBe('unknown');
  expect(sourceOf(undefined, undefined, false)).toBe('unknown');
});

it('knows this machine', () => {
  expect(['127.0.0.1', '127.9.9.9', '::1', '::ffff:127.0.0.1'].every(isLoopback)).toBe(true);
  expect(['0.0.0.0', '::', '128.0.0.1', '127.evil', ''].some(isLoopback)).toBe(false);
});
