import { it, expect } from 'vitest';
import { connection, origin } from './endpoint';
import { pinPostgres as pin } from '../../provider-net';
import { FakeClock } from '../../kernel';
const deps = { clock: new FakeClock(), kodaPorts: { list: () => [4100] } };
const remote = 'postgresql://reader@db.test/team';
it('L16 AC 28 defaults to verified TLS with exact consent for weaker modes', () => {
  expect(connection(remote)).toMatchObject({
    host: 'db.test',
    port: 5432,
    tls: 'verify-full',
    timeoutSeconds: 30,
  });
  const risk = { host: 'db.test', port: 5432, tls: 'require' } as const;
  expect(connection(remote, { tls: 'require', risk, timeoutSeconds: 300 }).tls).toBe('require');
  for (const wrong of [undefined, { ...risk, host: 'elsewhere.test' }, { ...risk, port: 8443 }])
    expect(() => connection(remote, { tls: 'require', risk: wrong })).toThrow();
  expect(() => connection(remote + '?sslmode=disable')).toThrow();
  for (const timeoutSeconds of [0, 1.4, 301])
    expect(() => connection(remote, { timeoutSeconds })).toThrow();
});
it.each([
  'postgres://localhost/db',
  'postgres://reader@localhost',
  'postgres://reader@/db',
  'postgres://reader@%2Ftmp/db',
  remote + '?options=abc',
  remote + '?host=x',
  remote + '#fragment',
  remote + '%00',
  'postgres://reader@db.test:0/db',
])('L16 AC 28 rejects malformed connection %s', (value) => {
  expect(() => connection(value)).toThrow();
});
it('L16 AC 28 pins the address, checking every DNS answer and excluding Koda ports', async () => {
  const local = connection('postgresql://reader@[::1]/postgres');
  expect(local.tls).toBe('disable');
  expect(origin(local)).toBe('postgresql://[::1]:5432');
  expect(await pin(deps, local)).toBe('::1');
  await expect(pin(deps, { ...local, port: 4100 })).rejects.toMatchObject({
    code: 'net.ssrf_blocked',
  });
  await expect(
    pin({ ...deps, resolver: async () => ['1.1.1.1', '169.254.169.254'] }, connection(remote)),
  ).rejects.toMatchObject({ code: 'net.ssrf_blocked' });
  await expect(
    pin({ ...deps, resolver: async () => ['127.0.0.1'] }, connection(remote)),
  ).rejects.toMatchObject({ code: 'net.ssrf_blocked' });
});
