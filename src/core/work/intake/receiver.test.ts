import { createHmac } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { fakeVendor, intakeHarness, OWNER, sourceOf } from './testing';

const KEY = 'app secret of this test';
const DAY = 24 * 3_600_000;

async function setup() {
  const x = intakeHarness(migratedTestDb(), [
    {
      source: 'whatsapp',
      events: [],
      paths: { poll: false, webhook: true },
      webhook: { scheme: 'whatsapp', recorded: true, secret: 'account', koda: false },
    },
    sourceOf('linear', fakeVendor()),
  ]);
  onTestFinished(() => x.close());
  const receive = vi.fn();
  const secret = vi.fn(() => Promise.resolve(KEY));
  x.chats['whatsapp'] = { secret, receive };
  await x.down();
  await x.up();
  const accountId = x.addAccount('whatsapp');
  const made = await x.service.register(
    { source: 'whatsapp', accountId, resource: 'messages', registration: 'manual' } as never,
    OWNER,
  );
  await x.flush();
  const row = () => x.subs()[0];
  const token = row()?.token ?? '';
  const post = (body: string, key = KEY) =>
    x.h.request(
      `/events/${token}`,
      { 'x-hub-signature-256': `sha256=${createHmac('sha256', key).update(body).digest('hex')}` },
      body,
    );
  const ask = (query: Record<string, string>, path = `/events/${token}`, headers = {}) =>
    x.h.request(`${path}?${new URLSearchParams(query)}`, headers, '', 'GET');
  return { x, made, row, token, post, ask, receive, secret, accountId };
}

it('L16 AC 32: a signed WhatsApp delivery reaches the bridge once, and a wrong signature never', async () => {
  const { x, made, row, post, receive, accountId } = await setup();
  expect(made.value).toMatchObject({ needsSecret: false, events: [], state: 'pending' });
  expect((await post('{"a":1}', 'another key')).status).toBe(401);
  expect(receive).not.toHaveBeenCalled();
  expect((await post('{"a":1}')).status).toBe(200);
  expect(receive).toHaveBeenCalledExactlyOnceWith(expect.anything(), accountId, { a: 1 });
  expect(row()?.state).toBe('verified');
  // Meta sends the same bytes again.
  expect((await post('{"a":1}')).status).toBe(200);
  expect(receive).toHaveBeenCalledTimes(1);
  // An account with a bridge needs its webhook although no trigger watches it.
  await x.pass(8 * DAY, DAY);
  expect(row()?.state).toBe('verified');
});

it('L16 AC 32: a delivery that could not be stored is asked for again', async () => {
  const { row, post, receive, secret } = await setup();
  receive.mockImplementationOnce(() => {
    throw new KodaError('core.internal');
  });
  expect((await post('{"a":1}')).status).toBe(503);
  expect(row()?.state).toBe('pending');
  secret.mockRejectedValueOnce(new KodaError('vault.locked'));
  expect((await post('{"a":1}')).status).toBe(503);
  expect((await post('{"a":1}')).status).toBe(200);
  expect(receive).toHaveBeenCalledTimes(2);
});

it('L18 AC 47: Meta gets its challenge back only for the right address and verify token', async () => {
  const { x, row, token, ask } = await setup();
  const good = {
    'hub.mode': 'subscribe',
    'hub.verify_token': token,
    'hub.challenge': '1158201444',
  };
  expect(await ask(good)).toEqual({
    status: 200,
    headers: { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' },
    body: '1158201444',
  });
  // It proves the address, not that deliveries are signed.
  expect(row()?.state).toBe('pending');
  for (const patch of [
    { 'hub.mode': 'unsubscribe' },
    { 'hub.verify_token': `${token.slice(1)}y` },
    { 'hub.verify_token': '' },
    { 'hub.challenge': '<b>1</b>' },
    { 'hub.challenge': 'a'.repeat(257) },
    { 'hub.challenge': '' },
  ])
    expect(await ask({ ...good, ...patch })).toEqual({ status: 404 });
  expect(await ask(good, `/events/${'a'.repeat(43)}`)).toEqual({ status: 404 });
  for (const headers of [{ origin: 'https://a.example' }, { upgrade: 'websocket' }])
    expect(await ask(good, undefined, headers)).toEqual({ status: 404 });

  const linear = await x.subscribe('linear', x.addAccount('linear'));
  const other = { ...good, 'hub.verify_token': linear.token };
  expect(await ask(other, `/events/${linear.token}`)).toEqual({ status: 404 });
});

it('L18 AC 47: questions of the address count for its rate and wrong tokens as bad signatures', async () => {
  const { row, post, token, ask } = await setup();
  await post('{}');
  const wrong = { 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '1' };
  for (let i = 0; i < 5; i += 1) await ask(wrong);
  expect(row()).toMatchObject({
    state: 'failing',
    last_error: 'automation.subscription_unverified',
  });
  for (let i = 0; i < 600; i += 1) await ask({ ...wrong, 'hub.verify_token': token });
  expect((await ask(wrong)).status).toBe(429);
});
