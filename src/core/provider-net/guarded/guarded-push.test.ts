import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  ENDPOINT,
  PUBLIC,
  startPushServer,
  type PushServer,
} from '../../../../test/fixtures/m10-push-server';
import { FakeClock } from '../../kernel';
import { createTransport } from '../transport';
import { createGuardedPush, type GuardedPush } from './guarded-push';

let server: PushServer;
let push: GuardedPush;
let close: () => void;
beforeEach(async () => {
  server = await startPushServer();
  const transport = createTransport(server.network.proxy, { ca: server.network.testPreviewCa });
  close = () => transport.close();
  push = createGuardedPush({
    clock: new FakeClock(),
    transport,
    resolver: server.network.resolver,
    sessionPorts: { forSession: () => Promise.resolve([]), all: () => Promise.resolve([]) },
    kodaPorts: { list: () => [] },
  });
});
afterEach(async () => {
  close();
  await server.close();
});
const request = { headers: { ttl: '60' }, body: Buffer.from([1, 2, 3]) };

it('L03 AC 56: an address inside is refused before a connection, at the check and at the send', async () => {
  for (const host of ['here.example', 'inside.example', '127.0.0.1', '10.0.0.5', '[::1]']) {
    const blocked = { code: 'net.ssrf_blocked' };
    await expect(push.check(`https://${host}/a`), host).rejects.toMatchObject(blocked);
    await expect(push.post(`https://${host}/a`, request), host).rejects.toMatchObject(blocked);
  }
  for (const url of ['http://push.example/a', 'nothing'])
    await expect(push.post(url, request)).rejects.toMatchObject({ code: 'net.blocked_scheme' });
  expect(server.connects).toEqual([]);
});

it('L03 AC 56: a redirect is the answer, and nobody goes there', async () => {
  server.respond((_req, res) => void res.writeHead(307, { location: '/other' }).end());
  expect(await push.post(`${ENDPOINT}a`, request)).toEqual({ status: 307 });
  expect(server.pushed.map(({ path }) => path)).toEqual(['/push/a']);
  expect(server.pushed[0]?.body).toEqual(request.body);
  expect(server.pushed[0]?.headers).toMatchObject({ 'user-agent': 'Koda-Push/1', ttl: '60' });
  expect(server.connects).toEqual([`${PUBLIC}:443`]);
});

it('L03 AC 56: an answer over 4 KiB is cut', async () => {
  // This answer has no end and the clock stands still, so only the cap can end the call.
  server.respond((_req, res) => {
    res.writeHead(201);
    const more = () => {
      while (!res.destroyed)
        if (!res.write(Buffer.alloc(65_536))) return void res.once('drain', more);
    };
    more();
  });
  expect(await push.post(`${ENDPOINT}a`, request)).toEqual({ status: 201 });
});
