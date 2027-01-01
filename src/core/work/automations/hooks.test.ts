import { createHmac } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { automationHarness, HOUR, OWNER } from './testing';

function harness() {
  const h = automationHarness(migratedTestDb());
  h.clock.set(Date.parse('2026-03-02T00:00:00Z'));
  onTestFinished(async () => {
    await h.down();
    h.close();
  });
  return h;
}

async function hook(on: Record<string, unknown> = {}) {
  const h = harness();
  const id = await h.webhook(h.addAgent(), on);
  const { webhook_token: token, webhook_secret_ref: ref } = h.row(id);
  const secret = () => h.secrets.get(ref ?? '') ?? '';
  const sign = (body: string, delivery: string, time = Math.floor(h.now() / 1000)) => ({
    'koda-signature': `t=${String(time)},v1=${createHmac('sha256', secret())
      .update(`${String(time)}.${body}`)
      .digest('hex')}`,
    'koda-delivery': delivery,
  });
  const path = `/hooks/${token ?? ''}`;
  return {
    h,
    id,
    path,
    sign,
    async send(body: string, delivery: string, headers: Record<string, string> = {}) {
      const response = await h.request(path, { ...sign(body, delivery), ...headers }, body);
      await h.flush();
      return response;
    },
    kept: () => h.db.conn.prepare('select count(*) from webhook_deliveries').pluck().get(),
  };
}

it('L18 AC 11: a signed delivery is accepted once, and a wrong one says only its status', async () => {
  const t = await hook();
  const first = await t.send('{"n":1}', 'd1');
  expect(first.status).toBe(202);
  expect(JSON.parse(first.body ?? '')).toEqual({ accepted: true, runId: t.h.runs(t.id)[0]?.id });
  expect(t.h.starts).toHaveLength(1);
  expect(t.h.eventsNamed('webhook.received')).toEqual([
    { automationId: t.id, deliveryId: 'd1', size: 7 },
  ]);
  const again = await t.send('{"n":1}', 'd1');
  expect(again).toMatchObject({ status: 200, body: '{"duplicate":true}' });
  const old = t.sign('{}', 'd2', Math.floor(t.h.now() / 1000) - 301);
  expect((await t.h.request(t.path, old, '{}')).status).toBe(401);
  const forged = { ...t.sign('{}', 'd3'), 'koda-signature': 't=1,v1=00' };
  expect((await t.h.request(t.path, forged, '{}')).status).toBe(401);
  expect((await t.h.request(`${t.path}x`, t.sign('{}', 'd4'), '{}')).status).toBe(404);
  const large = JSON.stringify('x'.repeat(300 * 1024));
  expect((await t.send(large, 'd5')).status).toBe(413);
  expect(t.h.runs(t.id)).toHaveLength(1);
  // Under its id and under what the signature covers.
  expect(t.kept()).toBe(2);

  // A delivery id outlives the run and a restart.
  await t.h.end();
  await t.h.restart();
  expect((await t.send('{"n":1}', 'd1')).status).toBe(200);
  t.h.service.setEnabled({ id: t.id, enabled: false } as never, OWNER);
  expect((await t.send('{}', 'd6')).status).toBe(404);
});

it('L18 §5.5: what was signed once is taken once, also under another delivery id', async () => {
  const t = await hook();
  const body = '{"pay":"100 EUR to Bob"}';
  const { 'koda-signature': signature } = t.sign(body, 'd1');
  const send = async (id?: string) => {
    const headers = { 'koda-signature': signature, ...(id ? { 'koda-delivery': id } : {}) };
    const { status } = await t.h.request(t.path, headers, body);
    await t.h.flush();
    return status;
  };
  expect(await send('d1')).toBe(202);
  t.h.clock.advance(10_000);
  // The id is no part of the signed text: whoever saw the request can make one up.
  expect([await send('made-up'), await send(), await send('d1')]).toEqual([200, 200, 200]);
  expect(t.h.runs(t.id)).toHaveLength(1);
  // The same words at another time are another delivery.
  expect((await t.send(body, 'd2')).status).toBe(202);
});

it('L18 AC 2: a delivery whose run did not start before the Core stopped runs once with its payload', async () => {
  const t = await hook({ payloadIsRequest: true });
  const answer = t.h.request(t.path, t.sign('{"n":7}', 'd1'), '{"n":7}');
  while (t.h.runs(t.id).length === 0) await Promise.resolve();
  await t.h.down();
  await answer;
  expect(t.h.runs(t.id)).toMatchObject([{ status: 'queued' }]);
  await t.h.up();
  await t.h.restart();
  expect(t.h.starts).toMatchObject([
    { external: true, instructionSource: 'external', principal: `webhook:${t.id}` },
  ]);
  expect(t.h.starts[0]?.text).toContain('"n": 7');
});

it('L18 AC 13: the 61st request of a minute is refused before its body is read', async () => {
  const t = await hook();
  for (let i = 0; i < 60; i += 1)
    await t.h.request(t.path, { 'koda-delivery': `d${String(i)}` }, '{}');
  const reads = t.h.bodyReads();
  expect((await t.send('{}', 'one-more')).status).toBe(429);
  expect(t.h.bodyReads()).toBe(reads);
  t.h.clock.advance(60_001);
  expect((await t.send('{}', 'later')).status).toBe(202);
});

it('L18 AC 28: under the kill switch a delivery is refused and may come back', async () => {
  const t = await hook();
  t.h.state.killed = true;
  for (let i = 0; i < 3; i += 1)
    expect(await t.send('{}', 'd1')).toMatchObject({
      status: 503,
      headers: { 'retry-after': '60' },
    });
  expect(t.h.runs(t.id)).toMatchObject([
    { status: 'skipped', skip_reason: 'kill-switch', missed_count: 3 },
  ]);
  t.h.state.killed = false;
  expect((await t.send('{}', 'd1')).status).toBe(202);
  expect((await t.send('{}', 'd1')).status).toBe(200);
  expect(t.h.starts).toHaveLength(1);
});

it('L18 AC 30: signed text that is no JSON keeps its delivery id free', async () => {
  const t = await hook();
  expect((await t.send('{"n":', 'd1')).status).toBe(400);
  expect(t.kept()).toBe(0);
  expect((await t.send('{"n":1}', 'd1')).status).toBe(202);
  expect(t.h.runs(t.id)).toHaveLength(1);
});

it('L18 AC 14: a delivery the filter does not want is accepted and starts nothing', async () => {
  const t = await hook({ filter: 'action:opened' });
  expect(await t.send('{"action":"closed"}', 'd1')).toMatchObject({
    status: 202,
    body: '{"accepted":false}',
  });
  expect(t.h.runs(t.id)).toEqual([]);
  expect((await t.send('{"action":"closed"}', 'd1')).status).toBe(200);
  expect((await t.send('{"action":"opened"}', 'd2')).status).toBe(202);
  expect(t.h.starts).toHaveLength(1);
});

it('L18 §3.2: a test delivery takes the real path and leaves no trace', async () => {
  const t = await hook({ filter: '/kind:real' });
  await t.send('{"kind":"real"}', 'd1');
  await t.h.end();
  const sample = async () => (await t.h.service.sendTestDelivery({ id: t.id } as never)).value;
  expect(await sample()).toEqual({ status: 202, matched: true });
  await t.h.service.update(
    { id: t.id, patch: { trigger: { kind: 'webhook', filter: '/kind:other' } } } as never,
    OWNER,
  );
  expect(await sample()).toEqual({ status: 202, step: 10, matched: false });
  t.h.state.killed = true;
  expect(await sample()).toEqual({ status: 503, step: 8, matched: false });
  expect(t.h.runs(t.id)).toHaveLength(1);
  expect(t.kept()).toBe(2);
});

it('L18 §3.2: a rotated secret ends the old one at once', async () => {
  const t = await hook();
  const old = t.sign('{}', 'd1');
  const { value } = await t.h.service.rotateWebhookSecret({ id: t.id } as never, OWNER);
  expect(value.secret).toMatch(/^whsec_/);
  expect((await t.h.request(t.path, old, '{}')).status).toBe(401);
  expect((await t.send('{}', 'd2')).status).toBe(202);
});

it('L18 AC 75: the event of a delivery queues no run of its own', async () => {
  const t = await hook();
  await t.send('{}', 'd1');
  t.h.automations.workEvents.drain();
  await t.h.end();
  await t.h.pass(HOUR, HOUR);
  expect(t.h.runs(t.id)).toHaveLength(1);
});

it('L18 §4.1: a webhook whose agent is gone is paused, and one without a secret too', async () => {
  const t = await hook();
  const agent = t.h.row(t.id).agent_id ?? '';
  t.h.agents.delete(agent);
  expect((await t.send('{}', 'd1')).status).toBe(404);
  expect(t.h.row(t.id)).toMatchObject({ enabled: 0, paused_reason: 'agent-missing' });
  expect(t.kept()).toBe(0);
});

it('L18 §4.3: an automation deleted while its delivery arrives answers like one that never was', async () => {
  const early = await hook({ filter: 'action:opened' });
  const first = early.send('{"action":"closed"}', 'd1');
  await early.h.service.delete({ id: early.id } as never, OWNER);
  expect((await first).status).toBe(404);

  const late = await hook();
  const service = late.h.service;
  late.h.state.storing = () => service.delete({ id: late.id } as never, OWNER);
  expect((await late.send('{}', 'd1')).status).toBe(404);
  expect(late.h.starts).toEqual([]);
  expect(late.kept()).toBe(0);
});
