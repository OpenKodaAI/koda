import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { storageLayout } from '../../storage';
import { startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, type Desktop } from './m4-fixture';

/** The restore of a backup from this computer (L03 §5.14 lifecycle, AC 39; L02 §5.8, AC 34). */

const desktop = desktopFixture(startFakeProviderServer);

async function allow(t: Desktop, agentId: string, toolName: string) {
  const { value } = await t.client.guardrails.createRule({
    rule: { agentId, effect: 'allow', matcher: { kind: 'tool' }, toolName },
  });
  return value.id;
}

async function backup(t: Desktop) {
  const { value } = await t.client.storage.backup({});
  await t.waitForJob(value.jobId);
  const found = (await t.client.storage.listBackups({})).items.find((b) => b.kind === 'manual');
  if (!found) throw new Error('no backup');
  return found;
}

const restore = (t: Desktop, id: string) =>
  t.client.storage.restore({ backupId: id, confirm: 'restore' });

const rules = async (t: Desktop) =>
  (await t.client.guardrails.rules({})).items.map(({ toolName, effect }) => [toolName, effect]);

/** Every covered table with a version of its rows, as the signed state records them. */
function versions(t: Desktop) {
  const row = t.db.prepare('select epoch, row_versions from guardrail_state').get() as {
    epoch: number;
    row_versions: string;
  };
  const byTable = JSON.parse(row.row_versions) as Record<string, Record<string, number>>;
  return { epoch: row.epoch, all: Object.values(byTable).flatMap((keys) => Object.values(keys)) };
}

const reported = (t: Desktop) =>
  t.db.prepare("select count(*) from events where name = 'row_mac.invalid'").pluck().get();

const asked = (t: Desktop) =>
  t.hostBridge.calls.filter((call) => call.method === 'os.confirm').map((call) => call.params);

async function withDeletedRule() {
  const t = await desktop();
  const { agent } = await t.chat();
  const id = await allow(t, agent.id, 'read_file');
  const saved = await backup(t);
  await t.client.guardrails.deleteRule({ ruleId: id });
  await allow(t, agent.id, 'write_file');
  return { t, agent, id, saved };
}

describe('restoring a backup of this computer', { timeout: 60_000 }, () => {
  it('L03 AC 39 / L02 AC 34: the confirm names the deleted rule, No keeps all, Yes signs it again', async () => {
    const { t, agent, id, saved } = await withDeletedRule();
    const before = versions(t);
    t.dialogs.confirmed = false;
    await expect(restore(t, saved.id)).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(asked(t).at(-1)).toMatchObject({
      detailKey: 'storage.confirm.restore_wider.detail',
      params: { rules: `read_file (${agent.name})`, folders: '-', other: '-', devices: 0 },
    });
    expect(await rules(t)).toEqual([['write_file', 'allow']]);
    expect(versions(t)).toEqual(before);

    t.dialogs.confirmed = true;
    await restore(t, saved.id);
    await t.restart('restore');
    expect(await rules(t)).toEqual([['read_file', 'allow']]);
    const after = versions(t);
    expect(after.epoch).toBeGreaterThan(before.epoch);
    // The rule and every other covered row carry the new version.
    expect(new Set(after.all)).toEqual(new Set([after.epoch]));
    expect(t.db.prepare('select mac from guardrail_rules where id = ?').pluck().get(id)).toMatch(
      new RegExp(`^vk_[^:]+:${after.epoch.toString()}:`),
    );
    // The load reported nothing, and the permission counts.
    expect(reported(t)).toBe(0);
    expect((await t.client.guardrails.state({})).integrity).toEqual({
      reviewPending: false,
      resets: [],
      anchorUnconfirmed: null,
    });
    await t.restart();
    expect(reported(t)).toBe(0);
    expect(versions(t)).toEqual(after);
  });

  it('keeps the keys of the providers and says when nothing is wider', async () => {
    const t = await desktop();
    await t.chat();
    const secrets = t.db.prepare('select secret_id, status from provider_credentials').all();
    const saved = await backup(t);
    t.dialogs.confirmed = true;
    await restore(t, saved.id);
    expect(asked(t).at(-1)).toMatchObject({ detailKey: 'storage.confirm.restore_kept.detail' });
    await t.restart('restore');
    expect(t.db.prepare('select secret_id, status from provider_credentials').all()).toEqual(
      secrets,
    );
  });

  it('takes the foreign branch when a row of the backup was changed outside Koda', async () => {
    const { t, saved } = await withDeletedRule();
    const { manual } = storageLayout(dirname(t.db.name));
    const [name] = readdirSync(manual);
    const path = join(manual, name ?? '');
    const db = new Database(path);
    db.prepare("update guardrail_rules set tool_name = 'shell'").run();
    db.close();
    t.dialogs.confirmed = true;
    await restore(t, saved.id);
    expect(asked(t).at(-1)).toMatchObject({ detailKey: 'storage.confirm.restore.detail' });
    await t.restart('restore');
    expect(await rules(t)).toEqual([]);
    expect(reported(t)).toBe(0);
  });

  it('refuses when the switch that stops everything was used while the dialog was open', async () => {
    const { t, saved } = await withDeletedRule();
    t.dialogs.confirmed = true;
    t.dialogs.whileAsking = () => t.client.guardrails.engageKillSwitch({});
    await expect(restore(t, saved.id)).rejects.toMatchObject({ code: 'db.conflict' });
    expect(await rules(t)).toEqual([['write_file', 'allow']]);
  });
});
