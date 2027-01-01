import { expect, it } from 'vitest';
import { crashAddress } from './crash-address';

it('L29 §5.9.2: takes the address of a project and no other one', () => {
  for (const text of [
    'https://abc123@sentry.example.com/1',
    'https://abc123@example.com/glitch/tip/42/',
    'http://key@127.0.0.1:9000/1',
  ])
    expect(crashAddress(text)).toBe(text);
  for (const text of [
    ...['sentry', 'https://sentry.example.com/1', 'https://key@sentry.example.com'],
    ...['https://key@sentry.example.com/shop', 'http://key@sentry.example.com/1'],
  ])
    expect(crashAddress(text), text).toBeUndefined();
  expect(crashAddress('')).toBeNull();
});
