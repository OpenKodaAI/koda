import { expect, it } from 'vitest';
import { routeOf } from './routes';

const ROOM = 'r'.repeat(43);
const TOKEN = 't'.repeat(43);
function ask(method: string, url: string, headers: Record<string, string> = {}, upgrade = false) {
  const all = { host: 'relay.test', ...headers };
  return routeOf(
    { method, url, headers: all, rawHeaders: Object.entries(all).flat() },
    upgrade,
    (id) => id === ROOM,
  );
}
const socket = (url: string, headers: Record<string, string> = {}) =>
  ask('GET', url, { upgrade: 'websocket', origin: 'https://relay.test', ...headers }, true);

it('L24 AC 28: 403 for a room that is not listed', () => {
  const other = 'b'.repeat(43);
  expect(ask('GET', `/r/${other}/`)).toEqual({ refuse: 403 });
  expect(ask('GET', `/r/${other}/assets/app.js`)).toEqual({ refuse: 403 });
  expect(socket(`/r/${other}/rpc`)).toEqual({ refuse: 403 });
  expect(ask('GET', `/r/${ROOM}/`)).toEqual({ file: '/' });
  expect(ask('HEAD', `/r/${ROOM}/pair?x=1`)).toEqual({ file: '/pair' });
});

it('L24 AC 33: 404 for a path of a webhook that does not read, and 405 before it', () => {
  const good = `/w/${ROOM}/hooks/${TOKEN}`;
  expect(ask('POST', good)).toEqual({ webhook: { roomId: ROOM, path: `hooks/${TOKEN}` } });
  expect(ask('POST', `/w/${ROOM}/events/${TOKEN}`)).toHaveProperty('webhook');
  for (const bad of [
    `${good}/`,
    `${good}/x`,
    `${good}?a=1`,
    `${good}#a`,
    `${good}a`,
    good.slice(0, -1),
    `/w/${ROOM}/other/${TOKEN}`,
    `/w/${ROOM}/hooks%2F${TOKEN}`,
    `/w/${ROOM}/hooks/%74${TOKEN.slice(1)}`,
    `/w/${ROOM}//hooks/${TOKEN}`,
    `/w/${'x'.repeat(43)}/hooks/${TOKEN}`,
    `/w/`,
  ])
    expect(ask('POST', bad), bad).toEqual({ refuse: 404 });
  for (const method of ['GET', 'PUT', 'HEAD', 'OPTIONS'])
    expect(ask(method, `${good}/x`)).toEqual({ refuse: 405, allow: 'POST' });
});

it('lets a browser in from the shell of this relay only', () => {
  expect(socket(`/r/${ROOM}/rpc`)).toEqual({ device: ROOM });
  for (const origin of ['http://relay.test', 'https://evil.test', 'null', 'https://relay.test:444'])
    expect(socket(`/r/${ROOM}/rpc`, { origin })).toEqual({ refuse: 403 });
  expect(ask('GET', `/r/${ROOM}/rpc`, { upgrade: 'websocket' }, true)).toEqual({ refuse: 403 });
  expect(socket(`/r/${ROOM}/rpc?x`)).toEqual({ refuse: 404 });
  expect(socket(`/r/${ROOM}/other`)).toEqual({ refuse: 404 });
  expect(ask('GET', `/r/${ROOM}/rpc`)).toEqual({ refuse: 404 });
});

it('knows nothing else', () => {
  expect(socket('/v1/core')).toEqual({ core: true });
  for (const url of ['/', '/v1/core', `/r/${ROOM}`, '/r/', 'relay.test:443', '*'])
    expect(ask('GET', url), url).toEqual({ refuse: 404 });
  expect(ask('POST', `/r/${ROOM}/`)).toEqual({ refuse: 405, allow: 'GET, HEAD' });
  expect(ask('GET', '/v1/core', { upgrade: 'h2c' }, true)).toEqual({ refuse: 400 });
  const twice = { method: 'GET', url: '/', headers: {}, rawHeaders: ['Host', 'a', 'host', 'b'] };
  expect(routeOf(twice, false, () => true)).toEqual({ refuse: 400 });
});
