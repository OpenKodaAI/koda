import { nativeDefinition } from '../../../../test/fixtures/tools/catalogue';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { createCoveredRows, type VaultInfo } from '../../secrets';
import { createCoveredSigning } from './covered';
import { registerCoveredRows } from './row-mac';
import {
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';

/**
 * adv-m3 tools #2 over a composed Core: each consumer of a covered table reads it through M's
 * verification (MAC and the version this process verified or signed), so a row changed in the
 * database after unlock — by any process that can open `koda.db` — is not honoured. The module
 * level cases (every table, replay and in-place) are in `secrets/row-mac/fresh.test.ts`.
 */

let t: ReturnType<typeof openTestCore> | undefined;
let boots = 0;
let home: ReturnType<typeof tempDir> | undefined;
let data: ReturnType<typeof tempDir> | undefined;
afterEach(() => {
  t?.close();
  home?.cleanup();
  data?.cleanup();
  t = undefined;
  boots = 0;
  home = undefined;
  data = undefined;
});

const PASS = 'covered rows pass phrase';

/** A Core on a kept data dir; `unlock: false` on a reopen leaves the vault locked. */
async function open(options: { unlock?: boolean; setup?: boolean } = {}) {
  home ??= tempDir('koda-covered-home-');
  const first = data === undefined;
  data ??= tempDir('koda-covered-data-');
  boots += 1;
  t = openTestCore({}, data.path, {
    // Keep generated event IDs distinct across repeated boots of the same data directory.
    clockStart: Date.UTC(2026, 0, boots),
    ports: {
      hostBridge: fakeHostBridge({
        'os.confirm': () => ({ confirmed: true }),
        'vault.anchorRead': () => ({ unsupported: true }),
      }),
      ...(options.setup === false ? {} : { keyWrapper: testKeyWrapper() }),
      osUser: fakeOsUser({ homeDir: home.path }),
    },
  });
  const client = createInProcessClient(t.core);
  if (options.setup === false) {
    await client.vault.status({});
    return client;
  }
  if (!first) {
    if (options.unlock !== false) await client.vault.unlock({ passphrase: PASS });
    return client;
  }
  await client.vault.setup({ method: 'passphrase', passphrase: PASS });
  // The first load (reset case) signs every sealed row.
  await expect
    .poll(() => db().conn.prepare('select mac from guardrail_state').pluck().get())
    .toMatch(/^vk_/);
  return client;
}

function db() {
  if (!t) throw new Error('no core');
  return t.core.db;
}

/** A write as another process with the database open would make it (the MAC is left alone). */
const foreign = (sql: string, ...params: unknown[]) =>
  db()
    .conn.prepare(sql)
    .run(...params);

describe('covered consumers verify at each read (adv-m3 tools #2)', () => {
  it('settings: a guardrails.* value changed after unlock is not honoured', async () => {
    const client = await open();
    await client.settings.set({ key: 'guardrails.denylistExtra', value: ['~/secret'] });
    expect(t?.core.settings.get('guardrails.denylistExtra')).toEqual(['~/secret']);
    foreign("update settings set value = '[]' where key = 'guardrails.denylistExtra'");
    expect(t?.core.settings.get('guardrails.denylistExtra')).toEqual(['~/secret']);
    expect((await client.settings.all({})).workspace['guardrails.denylistExtra']).toEqual([
      '~/secret',
    ]);
  });

  it('R5500: the statement that reads a covered row is prepared once for each table', async () => {
    await open();
    const registry = createCoveredRows();
    if (t) registerCoveredRows(t.core.ports, registry);
    const signing = createCoveredSigning({
      db: db(),
      registry,
      vault: {
        state: () => 'unlocked',
        onUnlocked: () => () => {},
      } as unknown as VaultInfo,
    });
    const prepare = vi.spyOn(db().conn, 'prepare');
    for (let i = 0; i < 5; i += 1) {
      signing.stored('agents', 'agt_' + i);
      signing.stored('guardrail_rules', 'gr_' + i);
    }
    expect(prepare).toHaveBeenCalledTimes(2);
    prepare.mockRestore();
  });

  it('L03 AC 32 / N18: the desktop sees the same narrowing after deletion as the policy', async () => {
    const client = await open();
    const key = 'guardrails.denylistExtra';
    await client.settings.set({ key, value: ['~/keep'] });
    foreign('delete from settings where key = ?', key);
    expect((await client.settings.all({})).workspace[key]).toEqual(['~/keep']);
    expect(t?.core.settings.get(key)).toEqual(['~/keep']);
  });

  it('L03 AC 32: before setup a foreign setting cannot expand the sandbox', async () => {
    const client = await open({ setup: false });
    const key = 'guardrails.sandboxReadExtra';
    if (!home) throw new Error('missing test home');
    foreign(
      "insert into settings (key,value,updated_at,updated_by) values(?,?,0,'system')",
      key,
      JSON.stringify([home.path]),
    );
    expect(t?.core.settings.get(key)).toEqual([]);
    expect((await client.settings.all({})).workspace[key]).toEqual([]);
    await expect(client.settings.set({ key, value: [home.path] })).rejects.toMatchObject({
      code: 'vault.locked',
    });
    await client.settings.set({ key: 'guardrails.denylistExtra', value: ['~/keep'] });
    expect(t?.core.settings.get('guardrails.denylistExtra')).toEqual(['~/keep']);
    expect((await client.settings.all({})).workspace['guardrails.denylistExtra']).toEqual([
      '~/keep',
    ]);
  });

  it('R102: a foreign consent before setup and a replay on restart are withheld', async () => {
    const client = await open({ setup: false });
    foreign('update model_defaults set fallback_allow_crossing = 1 where id = 1');
    expect((await client.providers.defaults({})).fallback.allowCrossing).toBe(false);
    const fallback = { enabled: true, modelId: null };
    expect((await client.providers.setFallback(fallback)).value.fallback.allowCrossing).toBe(false);
    await client.providers.setFallback({ ...fallback, allowCrossing: true });
    expect((await client.providers.defaults({})).fallback.allowCrossing).toBe(true);
    t?.close();
    const reopened = await open({ setup: false });
    expect((await reopened.providers.defaults({})).fallback.allowCrossing).toBe(false);
  });

  it('R102: editing the fallback without granting consent cannot sign a foreign grant', async () => {
    const client = await open();
    foreign('update model_defaults set fallback_allow_crossing = 1 where id = 1');
    await client.providers.setFallback({ enabled: true, modelId: null });
    expect((await client.providers.defaults({})).fallback.allowCrossing).toBe(false);
  });

  it('budgets: a raised limit is not honoured', async () => {
    const client = await open();
    const before = (await client.guardrails.budgets({})).find((b) => b.scope === 'run');
    foreign(
      "update budgets set limit_micro_usd = 900000000000 where id = 'bud_00000000000000000000000001'",
    );
    const after = (await client.guardrails.budgets({})).find((b) => b.scope === 'run');
    expect(after?.limitMicroUsd).toBe(before?.limitMicroUsd);
  });

  it('budgets: malformed overlays cannot bypass the signed limits or invalidate the RPC', async () => {
    const client = await open();
    await client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 1_000_000 });
    for (const [col, value] of [
      ['limit_tokens', '2'],
      ['limit_micro_usd', '-10'],
      ['warn_ratio', '0.01'],
    ]) {
      foreign(
        "insert into guardrail_narrowings(tbl,row_key,col,value,at,by) values ('budgets','bud_00000000000000000000000001',?,?,0,'system')",
        col,
        value,
      );
    }
    const row = (await client.guardrails.budgets({})).find((b) => b.scope === 'run');
    expect(row).toMatchObject({ limitMicroUsd: 1_000_000, limitTokens: 2_000_000, warnRatio: 0.8 });
  });

  it('keeps a stricter signed budget after a foreign write triggers automatic repair', async () => {
    const client = await open();
    const id = (await client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 1_000_000 })).value
      .id;
    foreign('update budgets set limit_micro_usd = 900000000, enabled = 0 where id = ?', id);
    const effective = async () => (await client.guardrails.budgets({})).find((b) => b.id === id);
    expect(await effective()).toMatchObject({ limitMicroUsd: 1_000_000, enabled: true });
    await expect
      .poll(async () => (await client.guardrails.state({})).integrity.resets)
      .toContainEqual({ table: 'budgets', id, cause: 'mac_mismatch' });
    expect(await effective()).toMatchObject({ limitMicroUsd: 1_000_000, enabled: true });
  });

  it('keeps a disabled tool disabled after automatic repair', async () => {
    const client = await open();
    await client.tools.setOverride({ name: 'read_file', enabled: false });
    foreign("update tool_definitions set enabled = 1 where name = 'read_file'");
    const enabled = async () => (await nativeDefinition(client, 'read_file'))?.enabled;
    expect(await enabled()).toBe(false);
    await expect
      .poll(async () => (await client.guardrails.state({})).integrity.resets)
      .toContainEqual({ table: 'tool_definitions', id: 'read_file', cause: 'mac_mismatch' });
    expect(await enabled()).toBe(false);
  });

  it('unsandboxed_targets: an allow_unsandboxed row inserted after unlock is not honoured', async () => {
    const client = await open();
    foreign(
      `insert into unsandboxed_targets (target_key, allow_unsandboxed, ack_at, ack_source, mac)
       values ('local', 1, 1, 'guardrails', 'vk_x:9:AAAA')
       on conflict (target_key) do update set allow_unsandboxed = 1, ack_at = 1`,
    );
    const local = (await client.guardrails.state({})).sandbox.find((r) => r.target === 'local');
    expect(local?.allowUnsandboxed).toBe(false);
  });

  it('model_defaults: a crossing consent written after unlock is not honoured', async () => {
    const client = await open();
    foreign('update model_defaults set fallback_allow_crossing = 1 where id = 1');
    expect((await client.providers.defaults({})).fallback.allowCrossing).toBe(false);
  });

  it('L26 AC 24: locked settings reject a widening and store a narrowing only in the overlay', async () => {
    await open();
    t?.close();
    const client = await open({ unlock: false });
    const key = 'guardrails.auditRetentionDays';
    const stored = () => db().conn.prepare('select value from settings where key=?').get(key);
    const overlay = () =>
      db()
        .conn.prepare(
          "select col, value from guardrail_narrowings where tbl='settings' and row_key=?",
        )
        .all(key);
    await expect(client.settings.set({ key, value: 30 })).rejects.toMatchObject({
      code: 'vault.locked',
    });
    expect(stored()).toBeUndefined();
    expect(overlay()).toEqual([]);
    await client.settings.set({ key, value: 120 });
    expect(stored()).toBeUndefined();
    expect(overlay()).toEqual([{ col: 'value', value: JSON.stringify('120') }]);
    expect((await client.settings.all({})).workspace[key]).toBe(120);
  });

  it('L26 AC 25: only an unlocked vault may reset a deny list and the deletion survives a reboot', async () => {
    let client = await open();
    const key = 'guardrails.denylistExtra';
    const stored = () => db().conn.prepare('select value, mac from settings where key=?').get(key);
    await client.settings.set({ key, value: ['~/protected'] });
    const signed = stored();
    expect(signed).toMatchObject({ mac: expect.stringMatching(/^vk_/) });
    t?.close();
    client = await open({ unlock: false });
    await expect(client.settings.reset({ keys: [key] })).rejects.toMatchObject({
      code: 'vault.locked',
    });
    expect(stored()).toEqual(signed);
    expect((await client.settings.all({})).workspace[key]).toEqual(['~/protected']);
    await client.vault.unlock({ passphrase: PASS });
    await client.settings.reset({ keys: [key] });
    expect(stored()).toBeUndefined();
    t?.close();
    client = await open();
    expect((await client.settings.all({})).workspace[key]).toEqual([]);
    expect((await client.guardrails.state({})).integrity.resets).toEqual([]);
    expect(
      db().conn.prepare("select count(*) from events where name='row_mac.invalid'").pluck().get(),
    ).toBe(0);
  });

  it('adv-m3 tools #11: a guardrails.* narrowing made while locked is decided on while locked', async () => {
    let client = await open();
    await client.settings.set({ key: 'guardrails.denylistExtra', value: ['~/a'] });
    t?.close();
    client = await open({ unlock: false });
    await client.settings.set({ key: 'guardrails.denylistExtra', value: ['~/a', '~/b'] });
    // The stored row is untouched (an overlay row holds the narrowing)...
    expect(
      db()
        .conn.prepare("select value from settings where key = 'guardrails.denylistExtra'")
        .pluck()
        .get(),
    ).toBe('["~/a"]');
    // ...and every reader of the kernel's settings already applies it.
    expect(t?.core.settings.get('guardrails.denylistExtra')).toEqual(['~/a', '~/b']);
    expect((await client.settings.all({})).workspace['guardrails.denylistExtra']).toEqual([
      '~/a',
      '~/b',
    ]);
  });
});

type Client = Awaited<ReturnType<typeof open>>;

async function deletionReported(client: Client, table: string, id: string) {
  const integrity = async () => (await client.guardrails.state({})).integrity;
  expect((await integrity()).reviewPending).toBe(true);
  await expect
    .poll(async () => (await integrity()).resets)
    .toContainEqual({ table, id, cause: 'deleted' });
}

describe('covered deletions after unlock over a composed Core', () => {
  it('the first integrity read detects a deleted singleton and the repair leaves review pending', async () => {
    const client = await open();
    foreign('delete from guardrail_state');
    await deletionReported(client, 'guardrail_state', '1');
    expect(db().conn.prepare('select review_pending from guardrail_state').pluck().get()).toBe(1);
  });

  it('budgets: the lowered limit applies immediately and after repair', async () => {
    const client = await open();
    const id = (await client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 1_000_000 })).value
      .id;
    foreign('delete from budgets where id = ?', id);
    const budget = async () => (await client.guardrails.budgets({})).find((b) => b.id === id);
    expect(await budget()).toMatchObject({ limitMicroUsd: 1_000_000 });
    await deletionReported(client, 'budgets', id);
    expect(await budget()).toMatchObject({ limitMicroUsd: 1_000_000 });
  });

  it('a replacement row cannot occupy the scope of a deleted budget', async () => {
    const client = await open();
    const id = (await client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 1_000_000 })).value
      .id;
    foreign(
      "update budgets set id = 'bud_00000000000000000000000009', limit_micro_usd = 900000000, enabled = 0 where id = ?",
      id,
    );
    const runs = async () =>
      (await client.guardrails.budgets({})).filter((row) => row.scope === 'run');
    const expected = [expect.objectContaining({ id, limitMicroUsd: 1_000_000, enabled: true })];
    expect(await runs()).toEqual(expected);
    await deletionReported(client, 'budgets', id);
    expect(await runs()).toEqual(expected);
  });

  it('settings: the signed deny list is preserved while the row is missing and after repair', async () => {
    const client = await open();
    const key = 'guardrails.denylistExtra';
    await client.settings.set({ key, value: ['~/protected'] });
    foreign('delete from settings where key = ?', key);
    expect(t?.core.settings.get(key)).toEqual(['~/protected']);
    await deletionReported(client, 'settings', key);
    expect(t?.core.settings.get(key)).toEqual(['~/protected']);
  });

  it('guardrail_rules: restores the verified scope of a deleted ask rule', async () => {
    const client = await open();
    const id = (
      await client.guardrails.createRule({
        rule: {
          effect: 'ask',
          matcher: { kind: 'host', host: 'api.example.org' },
          toolName: null,
          agentId: null,
          appliesUnattended: false,
        },
      })
    ).value.id;
    foreign('delete from guardrail_rules where id = ?', id);
    await deletionReported(client, 'guardrail_rules', id);
    expect(
      db()
        .conn.prepare('select effect, enabled, matcher from guardrail_rules where id = ?')
        .get(id),
    ).toMatchObject({
      effect: 'ask',
      enabled: 1,
      matcher: expect.stringContaining('api.example.org'),
    });
  });

  it('unsandboxed_targets: a deleted acknowledgement stays cleared', async () => {
    const client = await open();
    await client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
    foreign("delete from unsandboxed_targets where target_key='local'");
    await deletionReported(client, 'unsandboxed_targets', 'local');
    expect(
      (await client.guardrails.state({})).sandbox.find((r) => r.target === 'local')?.acknowledged,
    ).toBe(false);
  });

  it('trusted_folders: a missing signed grant stays absent', async () => {
    const client = await open();
    if (!home) throw new Error('no home');
    const project = join(home.path, 'project');
    mkdirSync(project);
    const id = (await client.folders.trust({ path: project })).value.path;
    foreign('delete from trusted_folders where path = ?', id);
    await deletionReported(client, 'trusted_folders', id);
    expect((await client.folders.list({})).items).toEqual([]);
  });

  it('egress_hosts: reports and removes the lost grant', async () => {
    const client = await open();
    await client.guardrails.addEgressHost({
      host: 'example.org',
      class: 'fetch-only',
      scope: 'global',
    });
    const id = String(
      db().conn.prepare("select id from egress_hosts where host='example.org'").pluck().get(),
    );
    foreign('delete from egress_hosts where id = ?', id);
    await deletionReported(client, 'egress_hosts', id);
    expect(db().conn.prepare('select id from egress_hosts where id = ?').get(id)).toBeUndefined();
  });

  it('tool_definitions: losing an override cannot expose the tool', async () => {
    const client = await open();
    await client.tools.setOverride({ name: 'read_file', enabled: false });
    foreign("delete from tool_definitions where name = 'read_file'");
    expect(await nativeDefinition(client, 'read_file')).toBeUndefined();
    // The tool listing itself notices the deletion, even without opening the integrity view.
    await expect
      .poll(() =>
        db()
          .conn.prepare("select enabled from tool_definitions where name = 'read_file'")
          .pluck()
          .get(),
      )
      .toBe(0);
    await deletionReported(client, 'tool_definitions', 'read_file');
    expect(await nativeDefinition(client, 'read_file')).toMatchObject({ enabled: false });
    t?.close();
    const reopened = await open();
    expect((await nativeDefinition(reopened, 'read_file'))?.enabled).toBe(false);
  });

  it('model_defaults: losing defaults grants no crossing consent', async () => {
    const client = await open();
    foreign('delete from model_defaults where id = 1');
    expect((await client.providers.defaults({})).fallback.allowCrossing).toBe(false);
    await deletionReported(client, 'model_defaults', '1');
    expect((await client.providers.defaults({})).fallback.allowCrossing).toBe(false);
  });
});
