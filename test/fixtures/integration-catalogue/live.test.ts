import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, expect, it, vi } from 'vitest';
import { live } from '../../../scripts/check-integrations-live.ts';

const fake = vi.hoisted(() => ({ lookup: vi.fn(), get: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: fake.lookup }));
vi.mock('node:https', () => ({ get: fake.get }));
beforeEach(() => {
  vi.clearAllMocks();
});
const url = 'https://api.github.com/';
const publicAnswer = { address: '8.8.8.8', family: 4 };
function respond(statusCode: number, body: string) {
  fake.lookup.mockResolvedValue([publicAnswer]);
  fake.get.mockImplementationOnce((_opts: unknown, callback: (res: PassThrough) => void) => {
    const stream = Object.assign(new PassThrough(), { statusCode });
    callback(stream);
    stream.end(body);
    return new EventEmitter();
  });
}
it('L16 AC 14 rejects unlisted destinations before DNS and refuses mixed public/private answers', async () => {
  await expect(live('https://unexpected.test/')).rejects.toThrow();
  expect(fake.lookup).not.toHaveBeenCalled();
  fake.lookup.mockResolvedValue([publicAnswer, { address: '127.0.0.1', family: 4 }]);
  await expect(live(url)).rejects.toThrow();
  expect(fake.get).not.toHaveBeenCalled();
});
it('L16 AC 14 pins TLS to a public address without forwarding credentials or following redirects', async () => {
  respond(302, '');
  expect(await live(url)).toEqual({ status: 302 });
  expect(fake.get).toHaveBeenCalledTimes(1);
  expect(fake.get.mock.calls[0]?.[0]).toMatchObject({
    hostname: publicAnswer.address,
    servername: 'api.github.com',
    path: '/',
    agent: false,
  });
  expect(fake.get.mock.calls[0]?.[0].headers).toEqual({
    host: 'api.github.com',
    'user-agent': 'Koda-Integration-Check',
  });
  respond(
    200,
    JSON.stringify({ current_user_url: 'https://api.github.com/user', unknown: 'ignored' }),
  );
  expect(await live(url)).toEqual({
    status: 200,
    fields: { current_user_url: 'https://api.github.com/user' },
  });
  respond(200, '<html/>');
  await expect(live(url)).rejects.toThrow('invalid metadata');
  respond(200, 'a'.repeat(8 * 1024 * 1024 + 1));
  await expect(live(url)).rejects.toThrow('response too large');
});

function failConnection(code: string) {
  fake.get.mockImplementationOnce(() => {
    const request = new EventEmitter();
    queueMicrotask(() => request.emit('error', Object.assign(new Error('fixture'), { code })));
    return request;
  });
}
const dualStack = [{ address: '2606:4700:4700::1111', family: 6 }, publicAnswer];
it('L16 AC 14 uses the other checked family after an unreachable route without a second lookup', async () => {
  failConnection('EHOSTUNREACH');
  respond(200, JSON.stringify({ current_user_url: 'https://api.github.com/user' }));
  fake.lookup.mockResolvedValue(dualStack);
  await expect(live(url)).resolves.toMatchObject({ status: 200 });
  expect(fake.lookup).toHaveBeenCalledTimes(1);
  expect(fake.get.mock.calls.map(([o]) => o.hostname)).toEqual(dualStack.map((a) => a.address));
  expect(fake.get.mock.calls[1]?.[0]).toMatchObject({
    servername: 'api.github.com',
    agent: false,
    signal: fake.get.mock.calls[0]?.[0].signal,
  });
});

it('L16 AC 14 keeps certificate errors and HTTP failures final even with a second address', async () => {
  fake.get.mockReset();
  failConnection('ERR_TLS_CERT_ALTNAME_INVALID');
  respond(403, '');
  fake.lookup.mockResolvedValue(dualStack);
  await expect(live(url)).rejects.toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  expect(fake.get).toHaveBeenCalledTimes(1);
  await expect(live(url)).resolves.toEqual({ status: 403 });
  expect(fake.get).toHaveBeenCalledTimes(2);
});
