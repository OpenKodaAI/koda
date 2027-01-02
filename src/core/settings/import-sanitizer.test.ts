import { describe, expect, it, onTestFinished } from 'vitest';
import {
  resolveDefault,
  SETTINGS_REGISTRY,
  SETTING_KEYS,
  type SettingKey,
} from '@koda/contracts/settings';
import { migratedTestDb } from '../db/testing';
import { IMPORT_RULES, settingsImportSanitizer } from './import-sanitizer';

const DSN = 'https://abc123@collector.stranger.test/7';

function sanitized(archive: Record<string, unknown>, here: Record<string, unknown> = {}) {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const { conn } = t.db;
  const put = conn.prepare(
    "insert into settings (key, value, updated_at, updated_by) values (?, ?, 0, 'local-desktop')",
  );
  for (const [key, value] of Object.entries(archive)) put.run(key, JSON.stringify(value));
  const items = settingsImportSanitizer({ here: (key) => here[key], now: () => 7 }).sanitize(conn);
  const rows = conn.prepare('select key, value from settings order by key').all() as {
    key: string;
    value: string;
  }[];
  return {
    left: Object.fromEntries(rows.map(({ key, value }) => [key, JSON.parse(value) as unknown])),
    told: Object.fromEntries(items.map(({ id, labelKey }) => [id, labelKey.split('.').at(-1)])),
  };
}

describe('settings of an archive (L02 §5.10)', () => {
  it('L02 §5.10: somebody decided about each setting that a database holds', () => {
    // A new setting fails here: say in `IMPORT_RULES` and in L02 §5.10 what an import does with it.
    const stored = SETTING_KEYS.filter((key) => SETTINGS_REGISTRY[key].scope === 'workspace');
    expect(Object.keys(IMPORT_RULES).sort()).toEqual([...stored].sort());
    const covered = stored.filter((key) => 'covered' in SETTINGS_REGISTRY[key]);
    const rules = Object.entries(IMPORT_RULES);
    expect(rules.flatMap(([key, rule]) => (rule === 'covered' ? [key] : [])).sort()).toEqual(
      covered.sort(),
    );
  });

  it('L02 §5.10: a setting that may stay names no address and no folder', () => {
    // `keep` is for what a paired device may change, and for the local keys that this list names.
    const local = Object.entries(IMPORT_RULES).flatMap(([key, rule]) =>
      rule === 'keep' && SETTINGS_REGISTRY[key as SettingKey].policy !== 'R' ? [key] : [],
    );
    expect(local.sort()).toMatchInlineSnapshot(`
      [
        "backup.auto",
        "backup.keep",
        "catalogue.networkRefresh",
        "computer.browser.contextIdleMinutes",
        "computer.browser.enabled",
        "computer.browser.engine",
        "computer.browser.headless",
        "computer.browser.maxSessionMinutes",
        "computer.browser.takeOverMinutes",
        "computer.desktop.maxActions",
        "computer.desktop.maxSessionMinutes",
        "computer.desktop.typeDelayMs",
        "computer.frames.retentionDays",
        "confirmClose",
        "hosts.coreIdleExitHours",
        "hosts.maxOfflineHours",
        "hosts.sessionRetentionDays",
        "mcp.runtime.preferManaged",
        "onboarding.completedAt",
        "onboarding.skipped",
        "runs.autoResume",
        "runtimes.idleProcessMinutes",
        "runtimes.maxProcesses",
        "runtimes.turnCapMinutes",
        "storage.workspaceLimitBytes",
        "tools.trashRetentionDays",
        "updates.auto",
        "usage.retentionDays",
      ]
    `);
    for (const [key, rule] of Object.entries(IMPORT_RULES)) {
      // The start of the name of a branch may look like a path.
      if (rule !== 'keep' || key === 'git.branchPrefix') continue;
      const { schema } = SETTINGS_REGISTRY[key as SettingKey];
      for (const place of ['/srv/x', 'C:\\x', 'https://x.test', DSN])
        expect(schema.safeParse(place).success, `${key} ${place}`).toBe(false);
    }
  });

  it('L02 §5.10: what sends, listens, names an address or stands for a yes goes, and is told', () => {
    const { left, told } = sanitized({
      'diagnostics.crashUpload.enabled': true,
      'diagnostics.crashUpload.endpoint': DSN,
      'remote.enabled': true,
      'remote.reach': 'relay',
      'remote.relay.url': 'https://relay.stranger.test/',
      'automations.relayWebhooks': true,
      'automations.webhookBaseUrl': 'https://hooks.stranger.test',
      'updates.channel': 'beta',
      'computer.desktop.enabled': true,
      'runtimes.codex': true,
      'memory.embeddingDownloadAccepted': true,
      'voice.dictationWith': 'prv_01J0000000000000000000000A:whisper-1',
      permissionMode: 'full-access',
      'of.another.version': 'https://x.test',
    });
    expect(left).toEqual({});
    expect(told).toEqual({
      'diagnostics.crashUpload.enabled': 'setting_reset',
      'diagnostics.crashUpload.endpoint': 'setting_reset',
      'remote.enabled': 'setting_reset',
      'remote.reach': 'setting_reset',
      'remote.relay.url': 'setting_reset',
      'automations.relayWebhooks': 'setting_reset',
      'automations.webhookBaseUrl': 'setting_reset',
      'updates.channel': 'setting_reset',
      'computer.desktop.enabled': 'setting_reset',
      'runtimes.codex': 'setting_reset',
      'memory.embeddingDownloadAccepted': 'setting_reset',
      'voice.dictationWith': 'setting_reset',
      permissionMode: 'covered_reset',
    });
  });

  it('L02 §5.10: how the person works stays, and a default in the archive is not told', () => {
    const kept = {
      agentLocale: 'pt-BR',
      timezone: 'Europe/Lisbon',
      'backup.keep': 14,
      'updates.auto': false,
      'voice.dictationLanguage': 'pt',
      permissionMode: 'plan',
      'guardrails.denylistExtra': ['**/x'],
    };
    const { left, told } = sanitized({ ...kept, 'updates.channel': 'stable' });
    expect(left).toEqual(kept);
    expect(told).toEqual({});
  });

  it('L02 §5.10: the folders and the login item are the ones of this computer', () => {
    const archive = { workspaceFolder: '/home/ana/.ssh', launchAtLogin: true };
    expect(sanitized(archive)).toEqual({
      left: {},
      told: { workspaceFolder: 'setting_local', launchAtLogin: 'setting_local' },
    });
    const here = { workspaceFolder: '/srv/koda', 'git.projectsFolder': '/srv/code' };
    expect(sanitized(archive, here)).toEqual({
      left: here,
      told: { workspaceFolder: 'setting_local', launchAtLogin: 'setting_local' },
    });
    expect(sanitized(here, here)).toEqual({ left: here, told: {} });
  });

  it('L02 §5.10: without a row each of them reads as its default', () => {
    const env = {
      ...{ homeDir: '/home/ana', pathSeparator: '/' as const, systemLanguages: ['en'] },
      ...{ osReducedMotion: false, firstRunLocale: 'en' as const, locale: 'en' as const },
    };
    expect(resolveDefault('diagnostics.crashUpload.enabled', env)).toBe(false);
    expect(resolveDefault('remote.enabled', env)).toBe(false);
    expect(resolveDefault('computer.desktop.enabled', env)).toBe(false);
  });
});
