import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { SourceDefinition } from './ports';
import { fakeVendor, intakeHarness, occurrence, OWNER, sourceOf, TEAM } from './testing';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const scope = { scope: { kind: 'team', ids: ['T1'] } };

function setup(patch: Partial<SourceDefinition> = {}) {
  const vendor = fakeVendor();
  const x = intakeHarness(migratedTestDb(), [sourceOf('linear', vendor, patch)]);
  onTestFinished(() => x.close());
  const accountId = x.addAccount('linear');
  const register = (registration: 'koda' | 'manual' = 'koda') =>
    x.service.register(
      { source: 'linear', accountId, resource: TEAM, registration } as never,
      OWNER,
    );
  return { x, vendor: vendor.state, accountId, register };
}

it('L18 AC 80: the hooks are deleted at the vendors, and what stays is named', async () => {
  const { x, vendor, accountId } = setup();
  await x.watch('linear', 'comment.created', scope);
  await x.subscribe('linear', accountId);
  x.h.db.conn
    .prepare(
      `insert into event_subscriptions (id, source, account_id, resource, receiver, token, scheme,
         registration, vendor_hook_id, reachability, created_at)
       values (?, 'linear', ?, 'linear-team:T1', 'host:hst_1', ?, 'jira', 'koda', 'wh_host', 'host', 0),
              (?, 'linear', ?, 'linear-team:T2', 'desktop', ?, 'jira', 'manual', null, 'tunnel', 0)`,
    )
    .run(
      x.h.ids.next('evs'),
      accountId,
      'h'.repeat(43),
      x.h.ids.next('evs'),
      accountId,
      'm'.repeat(43),
    );
  vendor.hooks.set('wh_host', { url: 'x', secretRef: 'y', events: [] });
  expect(vendor.hooks.size).toBe(2);
  const results = await x.intake.removeVendorHooks();
  expect(vendor.hooks.size).toBe(0);
  expect(results).toHaveLength(3);
  expect(results.filter(({ ok }) => ok)).toHaveLength(2);
  expect(results.find(({ ok }) => !ok)).toMatchObject({
    step: 'revoke',
    integrationId: 'linear',
    errorKey: 'storage.wipe.hook_left',
  });
});

it('L18 AC 80: a vendor that does not answer is recorded and does not hold the wipe', async () => {
  const { x, vendor, accountId } = setup();
  await x.watch('linear', 'comment.created', scope);
  await x.subscribe('linear', accountId);
  vendor.hang = true;
  const results = x.intake.removeVendorHooks();
  await x.h.turn();
  x.h.clock.advance(5_000);
  expect(await results).toMatchObject([{ ok: false, errorKey: 'storage.wipe.hook_left' }]);
});

it('L18 §5.16: a hook is made with our address and secret, and a refusal leaves no row', async () => {
  const { x, vendor, register } = setup();
  await x.watch('linear', 'comment.created', scope);
  vendor.hookError = new KodaError('integrations.scope_missing');
  await expect(register()).rejects.toMatchObject({ code: 'integrations.scope_missing' });
  expect(x.subs()).toEqual([]);
  vendor.hookError = null;
  const { value } = await register();
  const [sub] = x.subs();
  expect(value).toMatchObject({
    state: 'pending',
    url: `https://tunnel.test/events/${sub?.token}`,
    events: ['comment.created'],
    needsSecret: false,
  });
  expect(value).not.toHaveProperty('secretId');
  expect([...vendor.hooks.values()]).toEqual([
    { url: value.url, secretRef: sub?.secret_ref, events: ['comment.created'] },
  ]);
  expect(JSON.stringify(value)).not.toContain('a secret of this test');
});

it('L18 §5.16: without a public address, or without a recorded signature, there is no webhook', async () => {
  const { x, register } = setup();
  x.settings.baseUrl = null;
  await expect(register()).rejects.toMatchObject({ code: 'automation.no_reachable_address' });
  const other = setup({
    webhook: { scheme: 'linear', recorded: false, secret: 'koda', koda: true },
  });
  await expect(other.register()).rejects.toMatchObject({ code: 'automation.unknown_event' });
  expect(other.x.subs()).toEqual([]);
});

it('L24 §5.8.1: a hook of a vendor comes over the relay, which knows its path first', async () => {
  const { x, vendor, register } = setup();
  await x.watch('linear', 'comment.created', scope);
  const { listener } = x.h.automations;
  x.settings.baseUrl = null;
  x.h.relay.base = 'https://relay.test/w/room';
  const told: { paths: string[]; hooks: number }[] = [];
  listener.onAnnounced(() => told.push({ paths: listener.paths(), hooks: vendor.hooks.size }));
  const { value } = await register();
  const [sub] = x.subs();
  const path = `events/${sub?.token ?? ''}`;
  expect(value.url).toBe(`https://relay.test/w/room/${path}`);
  expect(sub).toMatchObject({ reachability: 'relay' });
  expect(told[0]).toEqual({ paths: [path], hooks: 0 });
  expect([...vendor.hooks.values()]).toMatchObject([{ url: value.url }]);

  // A tunnel is the first choice. The vendor hears of the new address.
  x.settings.baseUrl = 'https://tunnel.test';
  x.intake.refresh();
  await x.flush();
  expect([...vendor.hooks.values()]).toMatchObject([{ url: `https://tunnel.test/${path}` }]);
  expect(x.subs()).toMatchObject([{ reachability: 'tunnel' }]);
  await x.service.remove({ id: value.id }, OWNER);
  expect(told.at(-1)).toMatchObject({ paths: [] });
});

it('L18 §5.5: a vendor that wants an answer to its test needs a tunnel and not a relay', async () => {
  for (const scheme of ['slack', 'whatsapp'] as const) {
    const { x, register } = setup({
      webhook: { scheme, recorded: true, secret: 'vendor', koda: false },
    });
    x.settings.baseUrl = null;
    x.h.relay.base = 'https://relay.test/w/room';
    await expect(register('manual')).rejects.toMatchObject({
      code: 'automation.no_reachable_address',
    });
    x.settings.baseUrl = 'https://tunnel.test';
    await register('manual');
    // It may come that way only, so the relay does not hear of it.
    expect(x.h.automations.listener.paths()).toEqual([]);
  }
});

it('L18 §5.16: a pasted hook shows its secret once by reference, or asks for the one of the vendor', async () => {
  const { x, register } = setup();
  const { value } = await register('manual');
  expect(value.secretId).toBe(x.subs()[0]?.secret_ref.slice('secret://'.length));
  expect(value.needsSecret).toBe(false);
  await x.service.remove({ id: value.id }, OWNER);
  expect(x.subs()).toEqual([]);

  const other = setup({
    webhook: { scheme: 'jira', recorded: true, secret: 'vendor', koda: false },
  });
  const made = await other.register('manual');
  expect(made.value).toMatchObject({ needsSecret: true });
  expect((await other.x.deliver(other.x.subs()[0]?.token ?? '', 'd1')).status).toBe(401);
  await other.x.service.setSecret({ id: made.value.id, secretFormId: 'sec_form' } as never, OWNER);
  expect((await other.x.deliver(other.x.subs()[0]?.token ?? '', 'd1')).status).toBe(202);
  expect(other.x.subs()).toMatchObject([{ state: 'verified' }]);
});

it('L18 §4.5: verify waits for a delivery and fails after ten minutes', async () => {
  const { x, accountId } = setup();
  await x.watch('linear', 'comment.created', scope);
  const sub = await x.subscribe('linear', accountId);
  const id = sub.id as never;
  const late = x.service.verify({ id }, OWNER);
  const refused = expect(late).rejects.toMatchObject({
    code: 'automation.subscription_unverified',
  });
  await x.pass(11 * MINUTE);
  await refused;
  expect(x.subs()).toMatchObject([{ state: 'failing' }]);
  const waiting = x.service.verify({ id }, OWNER);
  await x.flush();
  expect(x.subs()).toMatchObject([{ state: 'pending' }]);
  await x.deliver(sub.token, 'd1');
  expect((await waiting).value.state).toBe('verified');
  expect(x.h.eventsNamed('event_subscription.changed').map(({ from, to }) => [from, to])).toEqual([
    ['pending', 'failing'],
    ['failing', 'pending'],
    ['pending', 'verified'],
  ]);
});

it('L18 §4.5: a new address goes to the vendor and has to be proved again', async () => {
  const { x, vendor, accountId } = setup();
  await x.watch('linear', 'comment.created', scope);
  const sub = await x.subscribe('linear', accountId);
  await x.deliver(sub.token, 'd1');
  x.settings.baseUrl = 'https://other.test';
  x.intake.refresh();
  await x.flush();
  expect(x.subs()).toMatchObject([{ state: 'pending' }]);
  expect([...vendor.hooks.values()]).toMatchObject([
    { url: `https://other.test/events/${sub.token}` },
  ]);
  await x.watch('linear', 'issue.created', scope);
  expect([...vendor.hooks.values()]).toMatchObject([
    { events: ['comment.created', 'issue.created'] },
  ]);
});

it('L18 §4.5: an account that is lost fails its subscription, and one that returns restarts it', async () => {
  const { x, accountId } = setup();
  await x.watch('linear', 'comment.created', scope);
  const sub = await x.subscribe('linear', accountId);
  await x.deliver(sub.token, 'd1');
  const account = x.accounts.get(accountId);
  if (!account) throw new Error('no account');
  account.status = 'expired';
  x.intake.refresh();
  await x.flush();
  expect(x.subs()).toMatchObject([
    { state: 'failing', last_error: 'integrations.account_expired' },
  ]);
  account.status = 'connected';
  x.intake.refresh();
  await x.flush();
  expect(x.subs()).toMatchObject([{ state: 'pending' }]);
});

it('L18 §4.5: a subscription nobody uses for seven days is removed at the vendor too', async () => {
  const { x, vendor, accountId } = setup();
  const id = await x.watch('linear', 'comment.created', scope);
  await x.subscribe('linear', accountId);
  await x.h.service.setEnabled({ id, enabled: false } as never, OWNER);
  await x.pass(6 * DAY, 60 * MINUTE);
  expect(x.subs()).toHaveLength(1);
  await x.pass(DAY + 2 * 60 * MINUTE, 60 * MINUTE);
  expect(x.subs()).toEqual([]);
  expect(vendor.hooks.size).toBe(0);
}, 60_000);

it('L18 §5.16: a Core that stopped while it registered removes the half-made subscription', async () => {
  const { x, vendor, register } = setup();
  await x.watch('linear', 'comment.created', scope);
  vendor.hang = true;
  void Promise.resolve(register()).catch(() => undefined);
  await x.flush();
  expect(x.subs()).toMatchObject([{ vendor_hook_id: null }]);
  await x.down();
  vendor.hang = false;
  await x.up();
  expect(x.subs()).toEqual([]);
});

it('L18 §4.5: removing an account takes everything of it and nothing of another', async () => {
  const { x, vendor, accountId } = setup();
  const other = x.addAccount('linear', { isDefault: false });
  await x.watch('linear', 'comment.created', scope);
  await x.watch('linear', 'comment.created', { ...scope, accountId: other });
  await x.subscribe('linear', accountId);
  vendor.polls = [{ events: [occurrence('comment.created', 'c1')] }];
  await x.pass(MINUTE);
  x.h.db.write((tx) => x.intake.accountRemoving(tx, accountId));
  for (const table of ['event_subscriptions', 'event_polls', 'event_items', 'event_keys'])
    expect(
      x.h.db.conn
        .prepare(`select count(*) from ${table} where account_id = ?`)
        .pluck()
        .get(accountId),
    ).toBe(0);
  expect(x.polls()).toMatchObject([{ account_id: other }]);
  // The same step inside a transaction that fails changes nothing.
  expect(() =>
    x.h.db.write((tx) => {
      x.intake.accountRemoving(tx, other);
      throw new Error('stop');
    }),
  ).toThrow('stop');
  expect(x.polls()).toMatchObject([{ account_id: other }]);
});

it('L18 §3.1: an event automation names the path in use now and the pace of its polls', async () => {
  const { x, accountId } = setup();
  const id = await x.watch('linear', 'comment.created', scope);
  const polled = await x.watch('linear', 'comment.created', { ...scope, delivery: 'poll' });
  const shown = async (of: string) => (await x.h.service.get({ id: of })).eventDelivery;
  const every = (pollSeconds: number) => ({
    active: 'poll',
    latencyKey: 'automations.latency.poll',
    pollSeconds,
  });
  expect(await shown(id)).toEqual({ mode: 'auto', ...every(60) });
  x.settings.pollSeconds = 300;
  expect(await shown(id)).toEqual({ mode: 'auto', ...every(300) });

  const sub = await x.subscribe('linear', accountId);
  expect(await shown(id)).toEqual({ mode: 'auto', ...every(300) });
  const head = x.h.feed.head();
  expect((await x.deliver(sub.token, 'd1')).status).toBe(202);
  await x.flush();
  expect(await shown(id)).toEqual({
    mode: 'auto',
    active: 'webhook',
    latencyKey: 'automations.latency.instant',
  });
  // Clients that show the old delay hear of it.
  expect(
    x.h.db.conn
      .prepare(
        "select 1 from change_feed where topic = 'automations' and entity_id = ? and change_seq > ?",
      )
      .get(id, head),
  ).toBeDefined();
  // This one asked for polls, and polls of the same resource go on at the full pace for it.
  expect(await shown(polled)).toEqual({ mode: 'poll', ...every(300) });
});

it('L18 §3.1: nothing is said about the delay while nothing brings the events', async () => {
  const { x, accountId } = setup();
  const id = await x.watch('linear', 'comment.created', scope);
  const account = x.accounts.get(accountId);
  if (account) account.status = 'expired';
  expect((await x.h.service.get({ id })).eventDelivery).toBeUndefined();
  const koda = await x.watch('koda', 'task.created');
  expect((await x.h.service.get({ id: koda })).eventDelivery).toEqual({
    mode: 'auto',
    active: 'stream',
    latencyKey: 'automations.latency.instant',
  });
});
