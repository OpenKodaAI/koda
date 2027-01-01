import { expect, it } from 'vitest';
import { FakeClock } from '../kernel';
import { createBlockedRedirects } from './blocked-redirects';

it('a late blocked reply cannot replace the next attempt for the same source', () => {
  const redirects = createBlockedRedirects(new FakeClock());
  const url = 'https://img.example/a.png';
  const first = redirects.begin(url);
  const next = redirects.begin(url);
  first('stale.example');
  expect(redirects.lookup(url)).toBeNull();
  next('new.example');
  expect(redirects.lookup(url)).toBe('new.example');
  redirects.begin(url);
  expect(redirects.lookup(url)).toBeNull();
});

it('retains only the latest 128 source URLs, even when an old request finishes after eviction', () => {
  const redirects = createBlockedRedirects(new FakeClock());
  const source = (i: number) => `https://img.example/${String(i)}.png`;
  const first = redirects.begin(source(0));
  for (let i = 1; i <= 128; i += 1) redirects.begin(source(i))('blocked.example');
  first('stale.example');
  expect(redirects.lookup(source(0))).toBeNull();
  expect(redirects.lookup(source(1))).toBe('blocked.example');
  expect(redirects.lookup(source(128))).toBe('blocked.example');
});

it('keeps out denied hostnames beyond the RPC limit', () => {
  const redirects = createBlockedRedirects(new FakeClock());
  const url = 'https://img.example/a.png';
  redirects.begin(url)('a.'.repeat(127) + 'com');
  expect(redirects.lookup(url)).toBeNull();
});
