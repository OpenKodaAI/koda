import { expect, it } from 'vitest';
import { RELAY_LIMITS } from 'koda-relay/protocol';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import { ask, toThisComputer } from '../../../../test/fixtures/m10-remote-relay';
import { POLL, desktopFixture, type Desktop } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { linearWebhook, moved, watching } from './m7-linear-fixture';
import { hookOn, relayOf, secretBody } from './m10-relay-fixture';
import { EVERY } from './m10-trust-fixture';

/** Webhooks of vendors over the real relay to the listener of L18 (L24 §5.8.1, L18 §5.5). */

const desktop = desktopFixture(
  () => startFakeProviderServer([...defaultRoutes]),
  undefined,
  undefined,
  undefined,
  () => ({ remote: { relayConnect: toThisComputer } }),
);
const relayed = (t: Desktop, value: boolean) =>
  t.client.settings.set({ key: 'automations.relayWebhooks', value });

it('L24 AC 32: a signed delivery comes over the relay only while the switch is on', async () => {
  const t = await desktop();
  const relay = await relayOf(t);
  await t.load([done]);
  const hook = await hookOn(t);
  const { canary, body } = secretBody();
  const post = (path: string) => ask(relay.port, path, { body, headers: hook.sign(body) });
  const token = (await hook.path()).split('/').at(-1) ?? '';
  const path = `/w/${relay.room}/hooks/${token}`;
  expect(await hook.view()).toMatchObject({ reachability: 'local' });
  expect((await post(path)).status).toBe(404);

  await relayed(t, true);
  expect(await hook.view()).toMatchObject({
    reachability: 'relay',
    url: `https://api.vendor.test:${relay.port.toString()}${path}`,
  });
  expect((await post(path)).status).toBe(202);
  // The status is the one of the listener, and it says no more.
  const wrong = await ask(relay.port, path, { body, headers: hook.sign(`${body} `) });
  expect(wrong).toMatchObject({ status: 401, body: Buffer.alloc(0) });
  expect(t.db.prepare('select automation_id from automation_runs').pluck().all()).toEqual([
    hook.id,
  ]);
  const large = Buffer.alloc(2 * RELAY_LIMITS.ingressBodyBytes, 'a');
  expect((await ask(relay.port, path, { body: large })).status).toBe(413);

  await t.client.remote.disable({});
  const away = await post(path);
  expect(away).toMatchObject({ status: 503, headers: { 'retry-after': '60' } });
  // Without its Core the relay has no address to give, so the page does not show one.
  expect(await hook.view()).toMatchObject({ reachability: 'local' });
  await t.client.remote.enable({});
  // The same second and the same body: L18 knows it already.
  expect((await post(path)).status).toBe(200);
  await relayed(t, false);
  expect((await post(path)).status).toBe(404);

  const said = relay.said();
  expect(said).toContain('404');
  for (const word of [canary, token, relay.room, '/w/', 'hooks', 'signature', '127.0.0.1'])
    expect(said).not.toContain(word);
});

it('L18 AC 51: the real relay carries a signed delivery, and a changed one is refused here', async () => {
  const x = await watching(desktop);
  const { settings } = x.t.client;
  const hook = await linearWebhook(x.t, x.accountId);
  await settings.set({ key: 'automations.webhookBaseUrl', value: null });
  const relay = await relayOf(x.t);
  await relayed(x.t, true);
  const path = `/w/${relay.room}/events/${hook.token}`;
  const send = async (delivery: string, change = (text: string) => text) => {
    const text = hook.body(moved({ id: 'i1' }, { title: 'Old' }));
    const headers = { ...hook.sign(text), 'linear-delivery': delivery };
    return (await ask(relay.port, path, { body: change(text), headers })).status;
  };
  expect(await send('r1')).toBe(202);
  expect(await send('r2', (text) => text.replace('Old', 'New'))).toBe(401);
  // A relay that sends one again gains nothing.
  expect(await send('r1')).toBe(200);
});

it('L24 AC 33: a path is open from the moment its token exists, and no other one is', async () => {
  const t = await desktop();
  const relay = await relayOf(t);
  await relayed(t, true);
  const headers = { 'content-type': 'application/json' };
  const post = (path: string) => ask(relay.port, path, { body: '{}', headers });
  expect((await post(`/w/${relay.room}/hooks/${'x'.repeat(43)}`)).status).toBe(404);
  const hook = await hookOn(t);
  const path = await hook.path();
  expect((await post(path)).status).toBe(401);
  for (const wrong of [`${path}/x`, `${path}?a=1`, path.replace('hooks/', 'hooks%2F')])
    expect((await post(wrong)).status, wrong).toBe(404);

  t.clock.advance(1_000);
  const many = await Promise.all(Array.from({ length: 11 }, () => post(path)));
  expect(many.map(({ status }) => status).sort()).toEqual([...Array<number>(10).fill(401), 429]);
  expect(many.find(({ status }) => status === 429)?.headers['retry-after']).toBe('1');
  await t.client.automations.delete({ id: hook.id });
  t.clock.advance(1_000);
  expect((await post(path)).status).toBe(404);
});

it('L24 AC 33: an answer of a phone does not wait for a flood of large webhooks', async () => {
  const t = await desktop();
  const relay = await relayOf(t);
  await relayed(t, true);
  const paths = [];
  for (const n of [1, 2, 3]) paths.push(await (await hookOn(t, `Rune ${n.toString()}`)).path());
  const { client } = await relay.device(EVERY);
  const { conversationId } = await t.chat('Ada');
  await t.load(RUN_FIXTURES.writeNeedsApproval.turns);
  const { runId = '' } = (
    await t.client.sessions.send({
      conversationId,
      text: 'Go on',
      uploadIds: [],
      delivery: 'queue',
    })
  ).value;
  await t.waitForRun(runId, 'waiting_approval');
  const { items } = await t.client.approvals.list({ state: 'pending' });
  const approvalId = items.find((one) => one.runId === runId)?.id ?? 'apr_none';

  t.clock.advance(1_000);
  const body = Buffer.alloc(RELAY_LIMITS.ingressBodyBytes, 'a');
  const statuses: number[] = [];
  const flood = paths.flatMap((path) =>
    Array.from({ length: 10 }, async () => {
      const { status } = await ask(relay.port, path, { body });
      statuses.push(status);
    }),
  );
  // 30 MiB are more frames than fit in a second, so from here on the flood waits for the clock.
  await expect.poll(() => statuses.length, POLL).toBeGreaterThan(0);
  const at = t.clock.now();
  await client.approvals.answer({ approvalId, answer: 'allow-once' });
  expect((await client.approvals.get({ approvalId })).state).not.toBe('pending');
  expect(t.clock.now()).toBe(at);
  expect(statuses.length).toBeLessThan(flood.length);
  await expect
    .poll(() => {
      t.clock.advance(1_000);
      return statuses.length;
    }, POLL)
    .toBe(flood.length);
  await Promise.all(flood);
  expect(await t.terminalRun(runId)).toBe('completed');
}, 60_000);
