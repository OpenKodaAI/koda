import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { assertCanaryFree } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { chatDesk, pair, type VendorId } from './m7-bridge-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const says = (text: string) => turn([{ text }]);
const VENDORS = ['telegram', 'discord', 'whatsapp'] as const;

async function desk(vendor: VendorId) {
  const d = await chatDesk(vendor, desktop);
  const { agent } = await d.t.chat('Rune');
  await d.bind(agent.id);
  return { d, agentId: agent.id };
}

it('L18 AC 79: an import brings neither pairings nor codes, and the people pair again', async () => {
  const { d, agentId } = await desk('telegram');
  await pair(d, '7');
  await d.code(true);
  expect(d.rows('select * from bridge_codes')).toHaveLength(1);
  const path = join(d.t.home, 'move.zip');
  d.t.dialogs.save = path;
  d.t.dialogs.confirmed = true;
  const { storage } = d.t.client;
  const out = await storage.export({ destination: { pick: true }, includeWorkspaceFiles: false });
  await d.t.waitForJob(out.value.jobId);
  const { value } = await storage.inspectImport({ archive: await d.t.grant(path) });
  const staged = await storage.import({ archiveId: value.archiveId, confirm: 'replace' });
  await d.t.waitForJob(staged.value.jobId);
  await d.t.restart('restore', { locked: true });
  expect(d.pairings()).toEqual([]);
  expect(d.rows('select * from bridge_codes')).toEqual([]);
  const report = await d.t.client.storage.lastImportReport({});
  expect(report?.source).toBe('import');
  expect(report?.disabled).toContainEqual(
    expect.objectContaining({ id: d.accountId, labelKey: 'storage.import.bridge_pair_again' }),
  );
  // Another computer has no keys of the first one, so the bot needs its token again.
  await d.t.client.vault.setup({ method: 'passphrase', passphrase: 'another long passphrase' });
  expect(await d.connect({ kind: 'reconnect', accountId: d.accountId })).toBe(d.accountId);
  await d.bind(agentId);
  await d.write('7', 'Hello again');
  await d.until(() => d.dropped()['unpaired'], 1_000);
  expect(d.runs()).toEqual([]);
});

it.each(VENDORS)('L18 AC 29: a %s message that comes twice starts one run', async (vendor) => {
  const { d } = await desk(vendor);
  await pair(d, '7');
  await d.t.load([says('Once.')]);
  if (d.peer.vendor === 'discord') {
    await d.write('7', 'Hello');
    const message = d.peer.history.at(-1);
    if (message) d.peer.dispatch(message);
  } else if (d.peer.vendor === 'whatsapp') {
    await d.write('7', 'Hello', { id: 'wamid.same' });
    await d.write('7', 'Hello', { id: 'wamid.same' });
  } else {
    await d.write('7', 'Hello');
    await d.answered(1);
    // The vendor was not told how far the Core read: it sends all of it again.
    d.t.db.prepare('delete from bridge_cursors').run();
    await d.t.restart(true);
    await d.until(() => d.one('select 1 from bridge_cursors'), 1_000);
  }
  await d.answered(1);
  await d.settle();
  expect(d.runs()).toHaveLength(1);
  expect(d.said().filter((text) => text === 'Once.')).toHaveLength(1);
});

it.each(VENDORS)(
  'L18 AC 29: a kill of the Core between the %s message and its run loses nothing',
  async (vendor) => {
    const { d } = await desk(vendor);
    await pair(d, '7');
    await d.t.load([says('Still here.')]);
    // Written down and not looked at yet.
    d.t.db.exec(
      `create trigger stop_delivery before insert on engine_external_deliveries
         begin select raise(abort, 'stop'); end`,
    );
    await d.write('7', 'Hello');
    expect(d.rows('select * from bridge_inbox')).toHaveLength(1);
    expect(d.runs()).toEqual([]);
    d.t.db.exec('drop trigger stop_delivery');
    await d.t.restart(true);
    await d.t.load([says('Still here.')]);
    await d.until(() => d.said().includes('Still here.'), 1_000);
    expect(d.runs()).toHaveLength(1);
    expect(d.rows('select * from bridge_inbox')).toEqual([]);
  },
);

it.each(VENDORS)(
  'L18 AC 60: a %s reply whose answer was lost is told to the person and never sent again',
  async (vendor) => {
    const { d } = await desk(vendor);
    await pair(d, '7');
    // The vendor has the message, and its answer does not arrive.
    d.peer.fail(() => {
      throw new Error('cut');
    });
    await d.t.load([says('Perhaps.')]);
    await d.write('7', 'Hello');
    await d.until(() => d.one("select 1 from bridge_replies where state = 'uncertain'"));
    const posts = d.requests.length;
    const told = () =>
      d.rows("select count from inbox_items where title_key = 'bridge.send_uncertain'");
    expect(told()).toEqual([{ count: 1 }]);
    await d.t.restart(true);
    d.t.clock.advance(120_000);
    await d.settle();
    // The next reply goes out, and the uncertain one does not go with it.
    await d.t.load([says('Next.')]);
    await d.write('7', 'And now?');
    await d.until(() => d.said().includes('Next.'), 1_000);
    expect(d.said()).not.toContain('Perhaps.');
    expect(told()).toEqual([{ count: 1 }]);
    expect(d.requests.length).toBeGreaterThan(posts);
  },
);

it.each(VENDORS)(
  'L18 AC 60: a %s reply that the vendor refuses for a while goes out later, in its order',
  async (vendor) => {
    const { d } = await desk(vendor);
    await pair(d, '7');
    d.peer.fail(() =>
      Response.json(
        { ok: false, parameters: { retry_after: 40 }, retry_after: 40, error: { code: 130_429 } },
        { status: 429, headers: { 'retry-after': '40' } },
      ),
    );
    await d.t.load([says('One.'), says('Two.')]);
    await d.write('7', 'First');
    await d.write('7', 'Second');
    await d.until(() => d.runs().filter(({ status }) => status === 'completed').length === 2);
    await d.settle();
    expect(d.said()).not.toContain('One.');
    d.t.clock.advance(39_000);
    await d.settle();
    expect(d.said()).not.toContain('One.');
    await d.until(() => d.said().includes('Two.'), 1_000);
    expect(d.said().slice(-2)).toEqual(['One.', 'Two.']);
    expect((await d.inbox()).filter(({ kind }) => kind === 'failed')).toEqual([]);
  },
);

it.each(VENDORS)(
  'L18 AC 79: %s listens only while the account is connected, has an agent and the Core runs',
  async (vendor) => {
    const { d } = await desk(vendor);
    const on = vendor === 'whatsapp' ? 0 : 1;
    await d.until(() => d.peer.open() === on);
    expect((await d.view()).state).not.toBe('off');
    await d.t.client.integrations.setAccountAgents({
      id: vendor,
      accountId: d.accountId,
      agentIds: [],
    });
    await d.settle();
    expect(d.peer.open()).toBe(0);
    expect((await d.view()).state).toBe('off');
    const quiet = d.requests.length;
    d.t.clock.advance(3_600_000);
    await d.settle();
    expect(d.requests.length).toBe(quiet);
    const { agent } = await d.t.chat('Vesna');
    await d.bind(agent.id);
    await d.until(() => d.peer.open() === on);
    await d.t.client.integrations.disconnectAccount({ id: vendor, accountId: d.accountId });
    await d.settle();
    expect(d.peer.open()).toBe(0);
    const again = await d.connect();
    await d.t.client.integrations.setAccountAgents({
      id: vendor,
      accountId: again as `acc_${string}`,
      agentIds: [agent.id],
    });
    await d.settle();
    await d.until(() => d.peer.open() === on);
    await d.t.restart(false);
    await d.settle();
    // The one of the new Core. The old one left nothing behind.
    await d.until(() => d.peer.open() === on, 1_000);
  },
);

it.each(VENDORS)('L18 AC 29: no secret and no code of %s is written down', async (vendor) => {
  const { d } = await desk(vendor);
  const code = await d.code(true);
  await d.write('7', `/pair ${code}`);
  await d.t.load([done]);
  await d.write('7', 'The word is heliotrope');
  await d.answered(1);
  const fields = Object.entries(d.peer.fields)
    .filter(([name]) => name !== 'phoneNumberId')
    .map(([, value]) => value);
  const payloads = [
    d.rows('select * from events'),
    d.rows('select * from inbox_items'),
    await d.view(),
    await d.t.client.integrations.list({}),
  ];
  await assertCanaryFree({ markers: fields, roots: [dirname(d.t.db.name)], payloads });
  // The database keeps a hash of the code, so only its own characters are looked for.
  expect(JSON.stringify(payloads)).not.toContain(code);
  for (const { name } of d.rows<{ name: string }>(
    "select name from sqlite_master where type = 'table' and sql like 'CREATE TABLE%'",
  ))
    expect(JSON.stringify(d.rows(`select * from "${name}"`)), name).not.toContain(code);
  expect(JSON.stringify(d.rows('select * from events'))).not.toContain('heliotrope');
});

it('L16 AC 32: a delivery of WhatsApp with a wrong signature is refused', async () => {
  const { d } = await desk('whatsapp');
  await pair(d, '7');
  if (!d.hook) throw new Error('hook');
  const { hook } = d;
  expect(await hook.post(hook.body('7', 'Hello'), 'another secret')).toBe(401);
  await d.settle();
  expect(d.runs()).toEqual([]);
  expect(d.rows('select * from bridge_inbox')).toEqual([]);
  await d.t.load([done]);
  expect(await hook.post(hook.body('7', 'Hello'))).toBeLessThan(203);
  await d.answered(1);
});
