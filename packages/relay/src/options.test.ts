import { expect, it } from 'vitest';
import { parseOptions } from './options';

const room = (at: number) => String(at).padStart(43, 'r');
const base = ['--room', room(1)];
const tls = ['--tls-cert', 'c.pem', '--tls-key', 'k.pem'];

it('starts with a certificate everywhere, and without one on this machine only', () => {
  expect(parseOptions([...base, ...tls])).toEqual({
    rooms: [room(1)],
    host: '::',
    port: 443,
    tls: { cert: 'c.pem', key: 'k.pem' },
  });
  const proxied = { rooms: [room(1)], host: '127.0.0.1', port: 8443, tls: undefined };
  expect(parseOptions([...base, '--behind-proxy'])).toEqual(proxied);
  expect(parseOptions([...base, '--behind-proxy', '--host', '::1'])).toHaveProperty('host', '::1');
  for (const host of ['0.0.0.0', '::', '192.168.1.2', 'localhost', 'relay.example.org'])
    expect(parseOptions([...base, '--behind-proxy', '--host', host])).toHaveProperty('wrong');
});

it('refuses to start without TLS or a proxy, with half a certificate, and with both', () => {
  for (const more of [[], tls.slice(0, 2), tls.slice(2), ['--behind-proxy', ...tls]])
    expect(parseOptions([...base, ...more])).toHaveProperty('wrong');
});

it('takes 1 to 100 rooms, each once', () => {
  const many = (count: number) => [
    '--behind-proxy',
    ...Array.from({ length: count }, (_, at) => ['--room', room(at)]).flat(),
  ];
  expect(parseOptions(many(0))).toHaveProperty('wrong');
  expect(parseOptions(many(100))).toHaveProperty('rooms.length', 100);
  expect(parseOptions(many(101))).toHaveProperty('wrong');
  expect(parseOptions([...many(1), ...many(1)])).toHaveProperty('rooms', [room(0)]);
  expect(parseOptions(['--behind-proxy', '--room', 'short'])).toHaveProperty('wrong');
});

it('takes the id of a room that begins with a dash', () => {
  // One id in 64 does, and without help it reads like the name of another option.
  const dashed = `-${'r'.repeat(42)}`;
  expect(parseOptions(['--room', dashed, '--behind-proxy'])).toHaveProperty('rooms', [dashed]);
  expect(parseOptions([`--room=${dashed}`, '--behind-proxy'])).toHaveProperty('rooms', [dashed]);
  expect(parseOptions(['--room', '--behind-proxy'])).toHaveProperty('wrong');
});

it('does not repeat a wrong argument', () => {
  for (const args of [
    ['--sekret=x'],
    ['sekret'],
    [...base, '--behind-proxy', '--port', 'sekret'],
  ]) {
    const parsed = parseOptions(args);
    expect(parsed).toHaveProperty('wrong');
    expect(JSON.stringify(parsed)).not.toContain('sekret');
  }
  expect(parseOptions(['--help'])).toEqual({ help: true });
});
