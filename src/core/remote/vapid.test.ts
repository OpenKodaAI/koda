import { expect, it } from 'vitest';
import { repository } from '../../../package.json';
import { vapidKey } from './vapid';

it('L24 §5.7: tells a push service the repository of this build, and no person', () => {
  const said = vapidKey(new Uint8Array(32).fill(7)).authorization('https://push.example.com/a', 0);
  const claims = said.split('.')[1] ?? '';
  expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
    ...{ aud: 'https://push.example.com', exp: 43_200 },
    sub: repository.url.replace(/\.git$/, ''),
  });
});
