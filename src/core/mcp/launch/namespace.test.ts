import { writeFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { createInbox } from '../../inbox';
import { createInventory } from '../tools/inventory';
import { createReviews } from '../tools/review';
import type { McpLauncherDeps } from './ports';
import { createMcpLauncher } from './index';

const tool = { name: 'find', inputSchema: { type: 'object' } };
const original = 'mcp__demo__find';
const target = 'mcp__renamed__find';
async function setup(done: (close: () => Promise<void>) => void) {
  const h = await harness();
  const { db } = h;
  const remove = vi.fn();
  const signing: NonNullable<McpLauncherDeps['signing']> = {
    unlocked: () => true,
    effective: (_, name) =>
      db.conn
        .prepare<[string], Record<string, string | number | null>>(
          'SELECT * FROM tool_definitions WHERE name=?',
        )
        .get(name),
    verifyStored: (_, name) =>
      db.conn.prepare('SELECT mac FROM tool_definitions WHERE name=?').pluck().get(name) ===
      'signed-' + name,
    async write(changes, fn) {
      return db.write((tx) => fn(tx, changes));
    },
    signStored(tx, _, name) {
      tx.conn.prepare('UPDATE tool_definitions SET mac=? WHERE name=?').run('signed-' + name, name);
      return 'signed-' + name;
    },
    apply: vi.fn(),
    async remove(keys, by, commit) {
      remove(keys(db.conn), by);
      return db.write(commit);
    },
  };
  const d = { ...h, signing, inbox: createInbox({ ...h, bus: h.domainBus }), policy: () => null };
  const m = createMcpLauncher(d);
  done(async () => {
    await m.close();
    await h.cleanup();
  });
  const reviews = createReviews(d);
  const { approved } = createInventory(d);
  async function enable(id: string) {
    const { configHash } = await m.getServer({ id }, desktop);
    const { toolsHash } = await reviews.observe(id, configHash, [tool], true);
    await reviews.enable(id, true, toolsHash, 'local-desktop');
  }
  const id = await h.setup();
  await enable(id);
  const definitions = () => db.conn.prepare('SELECT * FROM tool_definitions').all();
  const deny = () =>
    db.conn
      .prepare(
        `UPDATE tool_definitions SET enabled=0,classes_override='["execute"]',deferred_override=0`,
      )
      .run();
  const rename = () =>
    m.updateServer({ id, patch: { name: 'renamed', callTimeoutMs: 45000 } }, desktop);
  return { ...h, m, id, reviews, approved, signing, remove, enable, definitions, deny, rename };
}
it('L15 AC 39 resolves a reviewed name from the live namespace when its stored alias is stale', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.db.conn.prepare("UPDATE mcp_servers SET name='renamed'").run();
  expect(h.approved({ name: target })).toHaveLength(1);
  expect(h.approved({ name: original })).toEqual([]);
});
it('L15 AC 22 keeps the signed restrictions and search index on a consent-preserving edit', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.deny();
  const { value } = await h.rename();
  expect(value.enabled).toBe(true);
  expect(h.definitions()).toMatchObject([
    {
      name: target,
      enabled: 0,
      classes_override: '["execute"]',
      deferred_override: 0,
      timeout_ms: 45000,
      mac: 'signed-' + target,
    },
  ]);
  expect(h.db.conn.prepare('SELECT exposed_name FROM mcp_tools').pluck().get()).toBe(target);
  expect(h.db.conn.prepare('SELECT name FROM tool_definitions_fts').pluck().all()).toEqual([
    target,
  ]);
  expect(h.approved({ name: original })).toEqual([]);
});
it('L15 AC 13 removes a locked namespace and permits fresh reuse without inherited overrides', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.deny();
  h.signing.unlocked = () => false;
  await h.m.removeServer({ id: h.id }, desktop);
  expect(h.definitions()).toEqual([]);
  expect(h.remove).toHaveBeenCalledWith(
    [{ table: 'tool_definitions', key: original }],
    'local-desktop',
  );
  h.signing.unlocked = () => true;
  const id = await h.setup();
  await h.enable(id);
  expect(h.definitions()).toMatchObject([{ origin_ref: id, enabled: 1, classes_override: null }]);
});
it('L15 AC 4 withdraws the index on a consent reset and retains restrictions after enable', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.deny();
  const {
    value: { configHash },
  } = await h.m.updateServer({ id: h.id, patch: { args: [h.script, 'new'] } }, desktop);
  expect(h.definitions()).toEqual([]);
  await h.m.consent({ id: h.id, configHash }, desktop);
  await h.enable(h.id);
  expect(h.approved()).toEqual([]);
});
it('L15 AC 22 rejects another owner at the destination and rolls the edit back', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.db.conn
    .prepare(
      `INSERT INTO tool_definitions(name,origin,group_key,description,input_schema,classes,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at) SELECT ?,'native','files',description,input_schema,classes,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at FROM tool_definitions`,
    )
    .run(target);
  await expect(h.rename()).rejects.toMatchObject({ code: 'tool.name_conflict' });
  expect(h.approved({ name: original })).toHaveLength(1);
  expect(h.definitions()).toHaveLength(2);
});
it('L15 AC 24 withdraws definitions when pinned content drifts', async ({ onTestFinished }) => {
  const h = await setup(onTestFinished);
  await writeFile(h.script, 'process.exit(1)');
  await expect(h.m.start({ id: h.id }, desktop)).rejects.toMatchObject({
    code: 'mcp.consent_required',
  });
  expect(h.definitions()).toEqual([]);
});
it('L15 AC 22 refuses to sign a tampered override under a new alias', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.db.conn.prepare("UPDATE tool_definitions SET classes_override='[]',mac='invalid'").run();
  await expect(h.rename()).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  expect(h.definitions()).toMatchObject([{ name: original, mac: 'invalid' }]);
});
it('L15 AC 22 cannot replace a signed row with an unsigned alias when locked', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.signing.unlocked = () => false;
  await expect(h.rename()).rejects.toMatchObject({ code: 'vault.locked' });
  expect(h.definitions()).toMatchObject([{ name: original }]);
});
it('L15 AC 22 rejects a missing owner instead of publishing fresh defaults', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.db.conn.prepare("UPDATE tool_definitions SET origin_ref='other'").run();
  await expect(h.rename()).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  expect(h.definitions()).toMatchObject([{ name: original, origin_ref: 'other' }]);
});
it('L15 AC 4 retains a class raise for a permitted tool but discards a previous class exemption', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.db.conn.prepare(`UPDATE tool_definitions SET classes_override='["delete"]'`).run();
  const {
    value: { configHash },
  } = await h.m.updateServer({ id: h.id, patch: { args: [h.script, 'new'] } }, desktop);
  await h.m.consent({ id: h.id, configHash }, desktop);
  await h.enable(h.id);
  expect(h.approved()[0]?.row.risk).toEqual(expect.arrayContaining(['delete', 'execute']));
  expect(h.definitions()).toMatchObject([{ classes_override: null }]);
});
it('L15 AC 22 rejects stale reviews across the signing wait', async ({ onTestFinished }) => {
  const h = await setup(onTestFinished);
  const write = h.signing.write;
  h.signing.write = (changes, fn) => {
    h.db.conn.prepare('UPDATE mcp_tools SET user_enabled=0').run();
    return write(changes, fn);
  };
  await expect(h.rename()).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  expect(h.approved()).toEqual([]);
  expect(h.definitions()).toMatchObject([{ name: original }]);
});
it('L15 AC 22 does not replace a lost deny with fresh defaults on a timeout edit', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.deny();
  h.db.conn.prepare('DELETE FROM tool_definitions').run();
  await expect(
    h.m.updateServer({ id: h.id, patch: { callTimeoutMs: 45000 } }, desktop),
  ).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  expect(h.definitions()).toEqual([]);
});
it('L15 AC 22 keeps a denial through disable, rename and fresh preview', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  h.deny();
  await h.reviews.enable(h.id, false, undefined, 'local-desktop');
  await h.rename();
  await h.enable(h.id);
  expect(h.approved()).toEqual([]);
});
it('L15 AC 22 cannot shed a pending vault restriction by changing the alias', async ({
  onTestFinished,
}) => {
  const h = await setup(onTestFinished);
  const read = h.signing.effective;
  h.signing.effective = (table, name) => ({ ...read(table, name), enabled: 0 });
  await expect(h.rename()).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  expect(h.definitions()).toMatchObject([{ name: original }]);
});
