import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { storageLayout } from '../../storage';
import { desktopFixture } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
type Desk = Awaited<ReturnType<typeof desktop>>;
const DSN = 'https://abc123@collector.stranger.test/7';

/** Written as an archive of a stranger has it: no procedure of this computer was asked. */
const plant = (t: Desk, key: string, value: unknown) =>
  t.db
    .prepare(
      `insert or replace into settings (key, value, updated_at, updated_by)
       values (?, ?, 0, 'local-desktop')`,
    )
    .run(key, JSON.stringify(value));

const rows = (t: Desk) =>
  Object.fromEntries(
    (t.db.prepare('select key, value from settings').all() as { key: string; value: string }[])
      .filter(({ key }) => /^(diagnostics|updates|remote|automations|timezone|work)/.test(key))
      .map(({ key, value }) => [key, JSON.parse(value) as unknown]),
  );

/** The archive of another computer, with a file of an agent in the folder that it names. */
async function archive() {
  const t = await desktop();
  const folder = join(t.home, 'other', 'Koda');
  mkdirSync(join(folder, 'agents', 'nova'), { recursive: true });
  writeFileSync(join(folder, 'agents', 'nova', 'plan.txt'), 'plan');
  plant(t, 'workspaceFolder', folder);
  plant(t, 'diagnostics.crashUpload.endpoint', DSN);
  plant(t, 'diagnostics.crashUpload.enabled', true);
  plant(t, 'updates.channel', 'beta');
  plant(t, 'remote.enabled', true);
  plant(t, 'remote.reach', 'relay');
  plant(t, 'remote.relay.url', 'https://relay.stranger.test/');
  plant(t, 'automations.relayWebhooks', true);
  plant(t, 'automations.webhookBaseUrl', 'https://hooks.stranger.test');
  plant(t, 'timezone', 'Europe/Lisbon');
  t.db
    .prepare(
      `insert into skills (id, name, scope, source, scripts_trusted, created_at, updated_at)
       values ('skl_mine', 'mine', 'global', 'custom', 1, 0, 0)`,
    )
    .run();
  const path = join(t.home, 'move.zip');
  t.dialogs.save = path;
  t.dialogs.confirmed = true;
  const out = await t.client.storage.export({
    destination: { pick: true },
    includeWorkspaceFiles: true,
  });
  await t.waitForJob(out.value.jobId);
  return { path, folder };
}

async function imported(t: Desk, path: string) {
  t.dialogs.confirmed = true;
  const { storage } = t.client;
  const { value } = await storage.inspectImport({ archive: await t.grant(path) });
  const staged = await storage.import({ archiveId: value.archiveId, confirm: 'replace' });
  await t.waitForJob(staged.value.jobId);
  await t.restart('restore', { locked: true });
  const report = await t.client.storage.lastImportReport({});
  return (report?.disabled ?? []).map(({ id, labelKey }) => `${id} ${labelKey.split('.').at(-1)}`);
}

describe('the settings of an archive (L02 §5.10)', () => {
  it('L02 §5.10, L29 §5.9.2: an archive turns no way out on, and the report names each', async () => {
    const { path, folder } = await archive();
    const t = await desktop();
    const told = await imported(t, path);
    expect(rows(t)).toEqual({ timezone: 'Europe/Lisbon' });
    expect(told).toEqual(
      expect.arrayContaining([
        'diagnostics.crashUpload.enabled setting_reset',
        'diagnostics.crashUpload.endpoint setting_reset',
        'updates.channel setting_reset',
        'remote.enabled setting_reset',
        'remote.reach setting_reset',
        'remote.relay.url setting_reset',
        'automations.relayWebhooks setting_reset',
        'automations.webhookBaseUrl setting_reset',
        'workspaceFolder setting_local',
        'skl_mine skill_scripts_untrusted',
      ]),
    );
    expect(told).not.toContain('timezone setting_reset');
    const skills = t.db.prepare('select source, scripts_trusted as trusted from skills').all();
    expect(skills).toContainEqual({ source: 'custom', trusted: 0 });
    expect(skills).not.toContainEqual({ source: 'built-in', trusted: 0 });
    // The files are in the folder that Koda uses now, and not in the one that the archive names.
    const { workspace } = await t.client.settings.all({});
    expect(normalize(workspace.workspaceFolder)).toBe(join(t.home, 'Koda'));
    expect(existsSync(join(t.home, 'Koda', 'agents', 'nova', 'plan.txt'))).toBe(true);
    expect(workspace.workspaceFolder).not.toBe(folder);
  });

  it('L02 §5.10: a computer with a folder of its own keeps it, with the files in it', async () => {
    const { path } = await archive();
    const t = await desktop();
    const own = join(t.home, 'work');
    mkdirSync(own);
    plant(t, 'workspaceFolder', own);
    expect(await imported(t, path)).toContain('workspaceFolder setting_local');
    expect((await t.client.settings.all({})).workspace.workspaceFolder).toBe(own);
    expect(existsSync(join(own, 'agents', 'nova', 'plan.txt'))).toBe(true);
    expect(existsSync(join(t.home, 'Koda', 'agents', 'nova'))).toBe(false);
  });

  it.each([
    ['of this computer', false],
    ['that cannot be verified', true],
  ])('L02 §5.8: the restore of a backup %s keeps them', async (_which, foreign) => {
    const t = await desktop();
    const own = join(t.home, 'work');
    mkdirSync(own);
    plant(t, 'workspaceFolder', own);
    plant(t, 'diagnostics.crashUpload.enabled', true);
    plant(t, 'updates.channel', 'beta');
    t.dialogs.confirmed = true;
    const { storage } = t.client;
    const made = await storage.backup({});
    await t.waitForJob(made.value.jobId);
    plant(t, 'updates.channel', 'stable');
    const [backup] = (await storage.listBackups({})).items;
    if (!backup) throw new Error('no backup');
    if (foreign) {
      const { manual } = storageLayout(dirname(t.db.name));
      const file = new Database(join(manual, readdirSync(manual)[0] ?? ''));
      file.prepare("update guardrail_state set mac = 'unsigned'").run();
      file.close();
    }
    await storage.restore({ backupId: backup.id, confirm: 'restore' });
    await t.restart('restore', { locked: true });
    expect(rows(t)).toEqual({
      workspaceFolder: own,
      'diagnostics.crashUpload.enabled': true,
      'updates.channel': 'beta',
    });
  });
});
