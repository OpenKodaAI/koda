import { expect, it } from 'vitest';
import { toBase64Url } from './bytes';
import { describeDevice } from './device-name';
import { codeOfAddress, readPairingCode } from './pairing-code';
import { safeRoute } from './route';

const [t, k] = ['t'.repeat(43), toBase64Url(new Uint8Array(32).fill(9))];
const ORIGIN = 'https://koda.test';

it('L24 §5.4: reads the code of an address and nothing that only looks like one', () => {
  expect(readPairingCode(`#v=1&t=${t}&k=${k}`)).toEqual({
    token: t,
    coreKey: new Uint8Array(32).fill(9),
  });
  expect(readPairingCode('#/inbox')).toBeUndefined();
  expect(readPairingCode('')).toBeUndefined();
  for (const bad of [`#v=2&t=${t}&k=${k}`, `#v=1&t=short&k=${k}`, `#v=1&t=${t}&k=AA`, '#v=1'])
    expect(readPairingCode(bad), bad).toBe('unreadable');
});

it('L24 §5.4: a pasted code counts only at the address that it is for', () => {
  const hash = `#v=1&t=${t}&k=${k}`;
  expect(codeOfAddress(` ${ORIGIN}/pair${hash}\n`, ORIGIN)).toMatchObject({ token: t });
  for (const other of [
    `https://evil.test/pair${hash}`,
    `https://koda.test.evil.test/pair${hash}`,
    'x',
    ORIGIN,
  ])
    // prettier-ignore
    expect(codeOfAddress(other, ORIGIN), other).toBe('unreadable');
});

it('names the phone for the list on the computer', () => {
  const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile';
  expect(describeDevice(android)).toEqual({ name: 'Pixel 9', platform: 'android' });
  expect(describeDevice('Mozilla/5.0 (Linux; Android 10; K) Mobile').name).toBe('Android');
  expect(describeDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 5).platform).toBe('ios');
});

it('L24 §5.10: a notification opens a screen of the app and no other address', () => {
  expect(safeRoute('/chat/cnv_1')).toBe('/chat/cnv_1');
  for (const href of ['//evil.test', '/\\evil.test', 'https://evil.test', 'javascript:x', 7, null])
    expect(safeRoute(href), String(href)).toBe('/inbox');
});
