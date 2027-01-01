import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { lie, mirrorPair, replaced, said } from './m10-mirror-fixture';

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

const HOUR = 3_600_000;
const limited = (seconds = 3_600) => ({
  error: { kind: 'rate_limit', retryAfterS: seconds },
});

/** The bundles that the host got, in their order. */
function bundlesOf(h: Pair): RunBundleV1[] {
  const seen: RunBundleV1[] = [];
  replaced(h, 'runs', 'start', (honest, input) => {
    seen.push((input as { bundle: RunBundleV1 }).bundle);
    return honest(input);
  });
  return seen;
}
const chainOf = ({ models }: RunBundleV1) => models.map(({ role, modelId }) => [role, modelId]);
const typed = (h: Pair, conversationId: string, type: string) =>
  h
    .logs(conversationId)
    .here.filter((event) => event.type === type)
    .map(({ payload }) => JSON.parse(payload) as Record<string, unknown>);
const coolingOf = (h: Pair) =>
  h.t.db
    .prepare(
      "select credential_id as id, resets_at as until from usage_windows where source='none'",
    )
    .all();
const costs = (h: Pair, runId: string) =>
  h.t.db
    .prepare(
      `select model_id as model, credential_id as account, fallback_hop as hop, purpose
         from usage_events where run_id = ? order by rowid`,
    )
    .all(runId);

/** An agent whose second model is on another account, with or without the consent to go there. */
async function twoAccounts(allowCrossing: boolean) {
  const h = await pair();
  const other = await h.cloud('Second');
  await h.t.client.providers.setFallback({
    ...{ modelId: other.modelId, enabled: true, allowCrossing },
  });
  return { h, other };
}

describe.skipIf(process.platform === 'win32')('a model with a limit', { timeout: 60_000 }, () => {
  it('L24b §5.15: two agents pay for one provider with a key each, on the same host', async () => {
    const h = await pair();
    const { agents, providers } = h.t.client;
    const second = await providers.addCredential({
      ...{ connectionId: h.connectionId, secretFormId: await h.t.providerForm() },
      ...{ kind: 'api-key', label: 'Second key' },
    });
    const form = tableForm(h.connectionId, { modelId: h.modelId, name: 'Vera' });
    const { id } = (await agents.create({ form })).value;
    const { rev } = await agents.get({ id });
    const key = { providerId: h.connectionId as `prv_${string}`, modelId: h.modelId };
    await agents.update({ id, rev, patch: { ...key, credentialId: second.value.id } });
    await h.load([said('With the first key'), said('With the second key')]);
    const bundles = bundlesOf(h);
    for (const agentId of [h.agentId, id]) await h.ask(await h.talk('Keys', agentId), 'Hello');
    const refs = bundles.map(({ models }) => models[0]?.credentialRef);
    expect(new Set(refs).size).toBe(2);
    expect(h.host.prepare('select credential_id from usage_events order by rowid').all()).toEqual(
      refs.map((ref) => ({ credential_id: `crd_${ref!.slice(13)}` })),
    );
  });

  it('L24b AC 46: a host goes on with the fallback of the bundle and its own key', async () => {
    const { h, other } = await twoAccounts(true);
    const bundles = bundlesOf(h);
    await h.load([limited()]);
    await h.load([said('From the second')], other.connectionId);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Who answers?');
    expect(await h.said(conversationId)).toContainEqual(
      expect.objectContaining({ author: 'agent', text: 'From the second', status: 'complete' }),
    );

    const [bundle] = bundles;
    expect(chainOf(bundle!)).toEqual([
      ['primary', h.modelId],
      ['fallback', other.modelId],
    ]);
    const refs = bundle!.models.map(({ credentialRef }) => credentialRef);
    expect(new Set(refs).size).toBe(2);
    expect(bundle!.credentialRefs.map(({ ref }) => ref).sort()).toEqual([...refs].sort());
    expect(typed(h, conversationId, 'model.fallback')).toMatchObject([
      { from: h.modelId, to: other.modelId, reason: 'rate_limited' },
    ]);
    const runId = bundle!.run.id;
    // The account of the row there is the key that was lent for that model.
    const paid = h.host
      .prepare('select model_id, credential_id from usage_events where run_id = ? order by rowid')
      .all(runId);
    expect(paid).toEqual(
      bundle!.models.map(({ modelId, credentialRef }) => ({
        ...{ model_id: modelId, credential_id: `crd_${credentialRef!.slice(13)}` },
      })),
    );
    expect(h.t.db.prepare('select model_id from runs where id = ?').pluck().get(runId)).toBe(
      other.modelId,
    );
  });

  it('L24b AC 46: a hop to another account without the consent never reaches the host', async () => {
    const { h, other } = await twoAccounts(false);
    const bundles = bundlesOf(h);
    await h.load([limited()]);
    await h.load([said('Never')], other.connectionId);
    const conversationId = await h.talk();
    const { runId = '' } = await h.send(conversationId, 'Who answers?');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'held', hold_reason: 'usage-limit' });
    const [bundle] = bundles;
    expect(chainOf(bundle!)).toEqual([['primary', h.modelId]]);
    expect(bundle!.credentialRefs).toHaveLength(1);
    expect(JSON.stringify(bundle)).not.toContain(other.connectionId);
    expect(await h.calls(other.connectionId)).toEqual([]);
  });

  it('L24b AC 46: a compaction asks the model of the bundle', async () => {
    const { h, other } = await twoAccounts(true);
    h.t.db
      .prepare("update models set profile_json = json_set(profile_json, '$.contextWindow', 32000)")
      .run();
    await h.load(
      Array.from({ length: 12 }, (_, i) =>
        said(`Answer ${i}`, { usage: { input: 6_000 * (i + 1), output: 10 } }),
      ),
    );
    const conversationId = await h.talk();
    for (let i = 0; i < 5; i += 1) await h.ask(conversationId, `${i} ${'sea '.repeat(6_000)}`);
    expect(typed(h, conversationId, 'context.compacted').length).toBeGreaterThan(0);
    const summary = h.host
      .prepare("select model_id from usage_events where purpose = 'compaction'")
      .pluck();
    expect(new Set(summary.all())).toEqual(new Set([h.modelId]));
    expect(await h.calls(other.connectionId)).toEqual([]);
  });

  it('L21 AC 29: the rows of a fallback on a host say which hop they are', async () => {
    const { h, other } = await twoAccounts(true);
    const bundles = bundlesOf(h);
    await h.load([limited()]);
    await h.load([said('From the second')], other.connectionId);
    await h.ask(await h.talk(), 'Who answers?');
    const runId = bundles[0]!.run.id;
    await h.until(() => costs(h, runId)).toHaveLength(2);
    expect(costs(h, runId)).toMatchObject([
      { model: h.modelId, account: h.credentialId, hop: 0 },
      { model: other.modelId, account: other.credentialId, hop: 1 },
    ]);
  });

  it('L04 AC 35: the limit that a host met holds for the next run until its reset', async () => {
    const { h, other } = await twoAccounts(true);
    const bundles = bundlesOf(h);
    await h.load([limited(), said('From the first again')]);
    await h.load([said('One'), said('Two')], other.connectionId);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'One?');
    const [fell] = typed(h, conversationId, 'model.fallback');
    const until = Date.parse(String(fell?.['resetsAt']));
    await h.until(() => coolingOf(h)).toEqual([{ id: h.credentialId, until }]);

    await h.ask(conversationId, 'Two?');
    expect(chainOf(bundles[1]!)).toEqual([['primary', other.modelId]]);
    expect(bundles[1]!.credentialRefs).toHaveLength(1);
    // The first account was not asked again.
    expect(await h.calls()).toHaveLength(1);

    h.t.clock.advance(until - h.t.clock.now());
    await h.later(until - h.p.host.clock.now());
    const later = bundlesOf(h);
    await h.ask(conversationId, 'Three?');
    expect(chainOf(later[0]!)).toEqual([
      ['primary', h.modelId],
      ['fallback', other.modelId],
    ]);
    expect((await h.said(conversationId)).filter(({ author }) => author === 'agent')).toMatchObject(
      [{ text: 'One' }, { text: 'Two' }, { text: 'From the first again' }],
    );
  });

  it('L04 AC 35: a fallback without the consent is not in the bundle', async () => {
    const { h } = await twoAccounts(false);
    const bundles = bundlesOf(h);
    await h.load([said('Alone')]);
    await h.ask(await h.talk(), 'Who answers?');
    expect(chainOf(bundles[0]!)).toEqual([['primary', h.modelId]]);
    expect(bundles[0]).not.toHaveProperty('blockedModels');
  });

  it('L04 AC 36: a hop to an agent program without a login there is named and never asked', async () => {
    const h = await pair();
    const bundles = bundlesOf(h);
    const modelId = subscription(h);
    await h.t.client.providers.setFallback({ modelId, enabled: true, allowCrossing: true });
    await h.load([limited()]);
    const conversationId = await h.talk();
    const { runId = '' } = await h.send(conversationId, 'Who answers?');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'held', hold_reason: 'usage-limit' });
    expect(chainOf(bundles[0]!)).toEqual([['primary', h.modelId]]);
    expect(bundles[0]!.blockedModels).toEqual([modelId]);
    // The first thing that the host says about the run, before it asks a model.
    const types = h.logs(conversationId).here.map(({ type }) => type);
    expect(types.slice(types.indexOf('run.queued'))[1]).toBe('model.fallback_blocked');
    expect(typed(h, conversationId, 'model.fallback_blocked')).toEqual([
      { to: modelId, reason: 'unreachable' },
    ]);
    expect(types).not.toContain('model.fallback');
  });

  it('L04 AC 36: without the consent the hop is not even named', async () => {
    const h = await pair();
    const bundles = bundlesOf(h);
    const modelId = subscription(h);
    await h.t.client.providers.setFallback({ modelId, enabled: true, allowCrossing: false });
    await h.load([said('Alone')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Who answers?');
    expect(bundles[0]).not.toHaveProperty('blockedModels');
    expect(typed(h, conversationId, 'model.fallback_blocked')).toEqual([]);
  });

  it.each([
    ['in the past', -HOUR],
    ['in more than eight days', 9 * 24 * HOUR],
  ])('a reset %s is ignored, and the copy goes on', async (_name, ahead) => {
    const { h, other } = await twoAccounts(true);
    const bundles = bundlesOf(h);
    const resetsAt = new Date(h.t.clock.now() + ahead).toISOString();
    changed(h, { resetsAt });
    await h.load([limited()]);
    // The host itself does not ask the first one again.
    await h.load([said('One'), said('Two')], other.connectionId);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'One?');
    expect(typed(h, conversationId, 'model.fallback')).toMatchObject([{ resetsAt }]);
    await h.ask(conversationId, 'Two?');
    expect(coolingOf(h)).toEqual([]);
    expect(chainOf(bundles[1]!)[0]).toEqual(['primary', h.modelId]);
    expect(h.mirror(conversationId).sync_state).toBe('live');
  });

  it('a host cannot stop a model that is not in the bundle of its run', async () => {
    const { h, other } = await twoAccounts(true);
    const third = await h.cloud('Third');
    changed(h, { from: third.modelId, reason: 'usage_limit' });
    await h.load([limited()]);
    // The host itself does not ask the first one again.
    await h.load([said('One'), said('Two')], other.connectionId);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'One?');
    await h.ask(conversationId, 'Two?');
    expect(coolingOf(h)).toEqual([]);
    expect(limits(h)).toEqual([]);
  });

  it('a usage limit of a host is told as one of this desktop', async () => {
    const { h, other } = await twoAccounts(true);
    changed(h, { reason: 'usage_limit' });
    await h.load([limited()]);
    await h.load([said('One')], other.connectionId);
    await h.ask(await h.talk(), 'One?');
    await h.until(() => limits(h)).toMatchObject([{ credentialId: h.credentialId }]);
  });
});

/** A model of an agent program that this computer has a login for. */
function subscription(h: Pair): string {
  const id = 'prv_01JF0000000000000000000009';
  const { db } = h.t;
  db.prepare(
    `insert into provider_connections (id, brand, name, enabled, created_at, updated_at)
       values (?, 'anthropic', 'Subscription', 1, 0, 0)`,
  ).run(id);
  db.prepare(
    `insert into provider_credentials (id, connection_id, kind, label, status, created_at, updated_at)
       values (?, ?, 'cli', 'Login', 'ok', 0, 0)`,
  ).run('crd_01JF0000000000000000000009', id);
  db.prepare('update provider_connections set default_credential_id = ? where id = ?').run(
    'crd_01JF0000000000000000000009',
    id,
  );
  db.prepare(
    `insert into models (id, connection_id, slug, profile_json, profile_source, enabled, available, synced_at)
       select ?, ?, 'sonnet', json_set(profile_json, '$.runtime', 'claude-cli'), profile_source, 1, 1, 0
         from models where id = ?`,
  ).run(`${id}:sonnet`, id, h.modelId);
  return `${id}:sonnet`;
}

const limits = (h: Pair) =>
  (
    h.t.db
      .prepare("select payload from events where name = 'usage.limit_reached'")
      .pluck()
      .all() as string[]
  ).map((text) => JSON.parse(text) as unknown);

/** A host that says something else about its fallback. */
function changed(h: Pair, more: object) {
  lie(h, 'sessions', 'events', (page: { events: { type: string; payload: object }[] }) => ({
    ...page,
    events: page.events.map((event) =>
      event.type === 'model.fallback'
        ? { ...event, payload: { ...event.payload, ...more } }
        : event,
    ),
  }));
}
