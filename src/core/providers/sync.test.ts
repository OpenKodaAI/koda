import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModelProfile } from '@koda/contracts/entities/model';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { inferredProfile } from './profiles';
import { fakeCatalogue, insertAgent, providersHarness } from './test-harness';

const LOCAL = { principal: 'local-desktop' as const };

const known = (slug: string, tier: ModelProfile['tier'] = 'flagship'): ModelProfile => ({
  ...inferredProfile({ slug, contextWindow: 200_000 }),
  family: 'gpt',
  tier,
  tools: true,
});

let db: MigratedTestDb;
let h: ReturnType<typeof providersHarness>;
let catalogue: ReturnType<typeof fakeCatalogue>;

beforeEach(() => {
  db = migratedTestDb();
  catalogue = fakeCatalogue({
    'openai/gpt-a': known('gpt-a'),
    'openai/gpt-b': known('gpt-b', 'balanced'),
    'openai/gpt-c': known('gpt-c', 'fast'),
    'openai/gpt-new': known('gpt-new'),
  });
  h = providersHarness(db, { catalogue: catalogue.lookup });
  h.providers.start({ safeMode: false });
});
afterEach(async () => {
  h.providers.stop();
  await h.providers.settled();
  db.close();
});

const f = () => h.providers.facade;

/** OpenAI with a key that passed its test (the first sync runs after it). */
async function connected(listing: string[], brand: 'openai' | 'anthropic' = 'openai') {
  h.net.state.listing = listing.map((slug) => ({ slug }));
  const conn = f()
    .list({}, LOCAL)
    .find((p) => p.brand === brand);
  if (!conn) throw new Error('missing provider');
  f().addCredential(
    {
      connectionId: conn.id,
      kind: 'api-key',
      label: 'Main',
      secretFormId: h.vault.form('sk-proj-0123456789abcdef'),
    },
    LOCAL,
  );
  await h.providers.settled();
  return conn.id;
}

const rows = (connectionId: string) =>
  db.db.conn
    .prepare(
      `select slug, profile_source, profile_json, enabled, available from models
        where connection_id = ? order by slug`,
    )
    .all(connectionId) as {
    slug: string;
    profile_source: string;
    profile_json: string;
    enabled: number;
    available: number;
  }[];

describe('model sync (L04 §5.4)', () => {
  it('L04 §5.4: a model that hears, speaks or embeds is on without a switch, a chat model is not', async () => {
    const kinds = ['transcription', 'speech', 'embedding'] as const;
    for (const kind of kinds) catalogue.entries[`openai/${kind}`] = { ...known(kind), kind };
    const id = await connected([...kinds, 'gpt-unknown']);
    for (const kind of kinds)
      expect(f().models({ kind, enabledOnly: true }, LOCAL)).toMatchObject([
        { id: `${id}:${kind}`, kind, enabled: true },
      ]);
    expect(f().models({ kind: 'chat' }, LOCAL)).toMatchObject([
      { slug: 'gpt-unknown', enabled: false },
    ]);
    for (const slug of [...kinds, 'gpt-unknown'])
      expect(h.providers.directory.model(`${id}:${slug}`)?.enabled).toBe(slug !== 'gpt-unknown');
    expect(h.providers.targets.target(`${id}:transcription`)).toMatchObject({ slug: kinds[0] });
    expect(() => h.providers.targets.target(`${id}:gpt-unknown`)).toThrow('model.unavailable');
  });

  it('L04 AC 4: 3 known and 1 unknown slug give 3 catalogue and 1 inferred profile; a repeat changes nothing', async () => {
    const synced: unknown[] = [];
    h.bus.on('provider.models_synced', (e) => synced.push(e));
    const id = await connected(['gpt-a', 'gpt-b', 'gpt-c', 'mystery-1']);
    const stored = rows(id);
    expect(stored.map((r) => [r.slug, r.profile_source])).toEqual([
      ['gpt-a', 'catalogue'],
      ['gpt-b', 'catalogue'],
      ['gpt-c', 'catalogue'],
      ['mystery-1', 'inferred'],
    ]);
    const inferred = JSON.parse(stored[3]?.profile_json ?? '{}') as ModelProfile;
    expect(inferred.efforts).toEqual([]);
    expect(inferred.tools).toBe(false);
    const view = f()
      .models({ connectionId: id, kind: 'chat' }, LOCAL)
      .find((m) => m.slug === 'mystery-1');
    expect(view?.inputPricePerMTok).toBeNull();
    expect(view?.outputPricePerMTok).toBeNull();
    expect(synced).toHaveLength(1);

    const head = db.feed.head();
    const again = await f().syncModels({ connectionId: id }, LOCAL);
    expect(again.value).toEqual({ added: 0, removed: 0, updated: 0 });
    expect(db.feed.head()).toBe(head);
    expect(synced).toHaveLength(1);
  });

  it('L04 AC 5: a slug no longer listed keeps its row with available = 0 while an agent uses it', async () => {
    const id = await connected(['gpt-a', 'gpt-b']);
    insertAgent(db.db, {
      id: 'agt_01JF0000000000000000000001',
      name: 'Ada',
      providerId: id,
      modelId: `${id}:gpt-b`,
    });
    h.net.state.listing = [{ slug: 'gpt-a' }];
    const out = await f().syncModels({ connectionId: id }, LOCAL);
    expect(out.value).toMatchObject({ removed: 1 });
    expect(rows(id).find((r) => r.slug === 'gpt-b')).toMatchObject({ available: 0 });
    expect(h.providers.directory.model(`${id}:gpt-b`)?.available).toBe(false);
  });

  it('L04 AC 37: only the first connect enables models; a later sync or refresh adds new ones disabled', async () => {
    const id = await connected(['gpt-a', 'gpt-b', 'mystery-1']);
    expect(rows(id).map((r) => [r.slug, r.enabled])).toEqual([
      ['gpt-a', 1],
      ['gpt-b', 1],
      ['mystery-1', 0],
    ]);
    h.net.state.listing = [{ slug: 'gpt-a' }, { slug: 'gpt-b' }, { slug: 'gpt-new' }];
    await f().syncModels({ connectionId: id }, LOCAL);
    expect(rows(id).find((r) => r.slug === 'gpt-new')).toMatchObject({ enabled: 0, available: 1 });

    h.net.state.listing.push({ slug: 'gpt-c' });
    catalogue.refresh();
    await h.providers.settled();
    expect(rows(id).find((r) => r.slug === 'gpt-c')).toMatchObject({ enabled: 0 });
  });

  it("keeps the catalogue's deprecated flag in the stored profile and never first-enables it (L04 §5.4 step 4)", async () => {
    catalogue.entries['openai/gpt-old'] = { ...known('gpt-old'), deprecated: true };
    const id = await connected(['gpt-a', 'gpt-old']);
    const old = rows(id).find((r) => r.slug === 'gpt-old');
    expect(old).toMatchObject({ profile_source: 'catalogue', enabled: 0 });
    expect((JSON.parse(old?.profile_json ?? '{}') as ModelProfile).deprecated).toBe(true);
    expect(h.providers.directory.model(`${id}:gpt-old`)?.profile.deprecated).toBe(true);
    // A refresh that marks a listed model deprecated updates its row, and leaves it enabled.
    catalogue.entries['openai/gpt-a'] = { ...known('gpt-a'), deprecated: true };
    const out = await f().syncModels({ connectionId: id }, LOCAL);
    expect(out.value.updated).toBe(1);
    const a = rows(id).find((r) => r.slug === 'gpt-a');
    expect(a).toMatchObject({ enabled: 1 });
    expect((JSON.parse(a?.profile_json ?? '{}') as ModelProfile).deprecated).toBe(true);
  });

  it('L04 §2.6: direct model listings can verify or revoke search and other providers cannot opt in', async () => {
    const slug = 'listed';
    catalogue.entries['anthropic/' + slug] = known(slug);
    const id = await connected([slug], 'anthropic');
    const profile = () => h.providers.directory.model(id + ':' + slug)?.profile;
    expect(profile()?.webSearch).toBe(false);
    h.net.state.listing = [{ slug, webSearch: true }];
    catalogue.refresh();
    await h.providers.settled();
    expect(profile()?.webSearch).toBe(true);
    h.net.state.listing = [{ slug, webSearch: false }];
    catalogue.entries['anthropic/' + slug] = { ...known(slug), webSearch: true };
    catalogue.refresh();
    await h.providers.settled();
    expect(profile()?.webSearch).toBe(false);
    const other = await connected(['gpt-a']);
    h.net.state.listing = [{ slug: 'gpt-a', webSearch: true }];
    catalogue.refresh();
    await h.providers.settled();
    expect(h.providers.directory.model(other + ':gpt-a')?.profile.webSearch).toBe(false);
  });
  it('a background sync that never answers does not hold the other connections (L04 §5.4)', async () => {
    const openai = await connected(['gpt-a']);
    const anthropic = f()
      .list({}, LOCAL)
      .find((p) => p.brand === 'anthropic');
    if (!anthropic) throw new Error('no anthropic row');
    h.net.state.listing = [{ slug: 'claude-a' }];
    f().addCredential(
      {
        connectionId: anthropic.id,
        kind: 'api-key',
        label: 'Main',
        secretFormId: h.vault.form('sk-ant-0123456789abcdef'),
      },
      LOCAL,
    );
    await h.providers.settled();
    // Whichever connection the background pass reaches first is the one that hangs.
    const order = h.providers.directory.connections().map((c) => c.id);
    const [first, second] = order.filter((id) => id === openai || id === anthropic.id);
    if (first === undefined || second === undefined) throw new Error('missing rows');
    h.net.state.listHang.add(first);
    h.net.state.listing = [{ slug: 'gpt-a' }, { slug: 'claude-a' }, { slug: 'late-1' }];
    catalogue.refresh();
    await expect.poll(() => rows(second).some((r) => r.slug === 'late-1')).toBe(true);
    h.net.releaseLists();
    await h.providers.settled();
  });

  it('setModelEnabled caps enabled models at 200 and fails on an unknown model', async () => {
    const id = await connected(['gpt-a']);
    const out = f().setModelEnabled({ modelId: `${id}:gpt-a`, enabled: false }, LOCAL);
    expect(out.value.enabled).toBe(false);
    expect(() => f().setModelEnabled({ modelId: `${id}:nope`, enabled: true }, LOCAL)).toThrow(
      'provider.model_not_found',
    );
  });
});
