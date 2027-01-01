import { describe, expect, it } from 'vitest';
import { chatRoute } from './deep-link';

const id = '01JF0000000000000000000000';
const base = 'koda://chat/cnv_' + id;
const session = 'session=ses_' + id;
const message = 'message=msg_' + id;

describe('L06 §5.18 chat links', () => {
  it.each(['', '?' + session, '?' + message])(
    'opens a canonical conversation route %s',
    (suffix) => {
      expect(chatRoute(base + suffix)).toBe('/chat/cnv_' + id + suffix);
    },
  );
  it.each([
    '',
    '/chat/cnv_' + id,
    'https://chat/cnv_' + id,
    'koda://chat@other/cnv_' + id,
    'koda://chat/../cnv_' + id,
    'koda://chat/ses_' + id,
    base + '/',
    base + '\n',
    base + '#',
    base + '/run',
    base + '?',
    base + '?session=msg_' + id,
    base + '?message=ses_' + id,
    base + '?' + session + '&' + message,
    base + '?' + session + '&' + session,
    base + '?%73ession=ses_' + id,
    base + '?action=delete',
    base + '?' + message + '#/settings',
    base + '?' + message + '?',
    base + '%00',
  ])('drops malformed or unregistered targets (%s)', (url) => {
    expect(chatRoute(url)).toBeUndefined();
  });
});
