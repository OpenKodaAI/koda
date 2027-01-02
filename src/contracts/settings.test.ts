import { describe, expect, it } from 'vitest';
import { ENGINE_SETTINGS } from './settings/engine';
import { GENERAL_SETTINGS } from './settings/general';
import {
  REMOVED_SETTING_KEYS,
  SETTINGS_REGISTRY,
  SETTINGS_STORED_ELSEWHERE,
  SETTING_KEYS,
  isSettingKey,
  resolveDefault,
  settingDef,
  type DefaultEnv,
} from './settings';

const posix: DefaultEnv = {
  homeDir: '/home/ana',
  pathSeparator: '/',
  systemLanguages: ['pt-PT', 'en'],
  osReducedMotion: true,
  firstRunLocale: 'pt-BR',
  locale: 'pt-BR',
};
const windows: DefaultEnv = {
  homeDir: 'C:\\Users\\ana\\',
  pathSeparator: '\\',
  systemLanguages: [],
  osReducedMotion: false,
  firstRunLocale: 'en',
  locale: 'en',
};

function valid(key: string, value: unknown): boolean {
  const def = settingDef(key);
  if (!def) throw new Error(`no key ${key}`);
  return def.schema.safeParse(value).success;
}

/**
 * The contract tests also typecheck under the renderer's tsconfig (no Node types), so `node:fs` is
 * loaded through an untyped specifier and given the one signature used here.
 */
type ReadFile = (path: URL, encoding: 'utf8') => string;
const FS: string = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync: ReadFile };
const L26 = readFileSync(
  new URL('../../docs/spec/logic/L26-settings-profile-first-run.md', import.meta.url),
  'utf8',
);

/** Keys named in a backticked first cell of the L26 §5.1 tables (`/ .x` suffixes expanded). */
function keysInL26(from: string, to: string): string[] {
  const section = L26.slice(L26.indexOf(from), L26.indexOf(to));
  return section
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => {
      const cell = line.split('|')[1] ?? '';
      const tokens = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');
      const first = tokens[0] ?? '';
      const area = first.slice(0, first.lastIndexOf('.'));
      return tokens.map((t) => (t.startsWith('.') ? `${area}${t}` : t));
    })
    .map((t) => t.replace(/ \(L\d+\)$/, ''));
}

describe('settings registry (L26 §5.1)', () => {
  it('declares every key of the L26 §5.1 tables, and nothing else (AC 1)', () => {
    const documented = keysInL26('### 5.1', '**Stored elsewhere');
    expect(documented.length).toBeGreaterThan(100);
    expect([...SETTING_KEYS].sort()).toEqual([...new Set(documented)].sort());
  });

  it('lists every removed key of §5.1, none of which is a registry key', () => {
    const removed = keysInL26('**Removed keys**', 'Validation: unknown key');
    expect(Object.keys(REMOVED_SETTING_KEYS).sort()).toEqual([...new Set(removed)].sort());
    for (const key of Object.keys(REMOVED_SETTING_KEYS)) expect(isSettingKey(key)).toBe(false);
    for (const id of Object.keys(SETTINGS_STORED_ELSEWHERE)) expect(isSettingKey(id)).toBe(false);
  });

  it('gives every key a scope, policy, owner, effect and a default its schema accepts (AC 1)', () => {
    for (const key of SETTING_KEYS) {
      const def = SETTINGS_REGISTRY[key];
      expect(['workspace', 'device']).toContain(def.scope);
      expect(['L', 'R', 'S']).toContain(def.policy);
      expect(def.owner).toMatch(/^L\d{2}b?( §[\d.]+)?$/);
      expect(def.effect.length).toBeGreaterThan(0);
      expect('writtenBy' in def).toBe(def.policy === 'S');
      for (const env of [posix, windows]) {
        expect(def.schema.safeParse(resolveDefault(key, env)).success, key).toBe(true);
      }
    }
  });

  it('marks exactly the guardrails.* keys as covered rows (§2.1)', () => {
    for (const key of SETTING_KEYS) {
      expect('covered' in SETTINGS_REGISTRY[key], key).toBe(key.startsWith('guardrails.'));
    }
    expect(SETTINGS_REGISTRY['guardrails.denylistExtra'].covered?.narrower).toBe('longer-list');
    expect(SETTINGS_REGISTRY['guardrails.auditRetentionDays'].covered?.narrower).toBe('higher');
  });

  it('keeps device scope for presentation keys only', () => {
    const device = SETTING_KEYS.filter((k) => SETTINGS_REGISTRY[k].scope === 'device').sort();
    expect(device).toEqual(
      [
        'theme',
        'translucentFrame',
        'density',
        'locale',
        'reduceMotion',
        'animateMascots',
        'usageDisplay',
        'statusBarDetail',
        'fontSize',
        'chatWidth',
        'activityDetail',
        'sendWith',
        'landingPage',
        'nav.lastRoute',
        'dateFormat',
        'timeFormat',
        'shortcuts.overrides',
      ].sort(),
    );
    for (const key of device) expect(SETTINGS_REGISTRY[key].policy).toBe('R');
  });

  it('makes every key §7 names local-only (or command-only)', () => {
    const exact = [
      'launchAtLogin',
      'permissionMode',
      'workspaceFolder',
      'git.worktreePath',
      'git.projectsFolder',
      'git.autoCleanupWorktrees',
      'storage.workspaceLimitBytes',
      'catalogue.networkRefresh',
      'runs.autoResume',
      'memory.embeddingDownloadAccepted',
      'voice.dictationWith',
      'usage.retentionDays',
      'mcp.runtime.preferManaged',
      'automations.relayWebhooks',
      'automations.wakeToRun',
      'runtimes.maxProcesses',
      'runtimes.idleProcessMinutes',
      'runtimes.turnCapMinutes',
    ];
    const prefixes = [
      'updates.',
      'backup.',
      'guardrails.',
      'remote.',
      'computer.',
      'labs.',
      'diagnostics.crashUpload.',
      'hosts.',
    ];
    const local = SETTING_KEYS.filter(
      (k) =>
        exact.includes(k) ||
        (prefixes.some((p) => k.startsWith(p)) && k !== 'hosts.watchPollSeconds'),
    );
    for (const key of local) expect(['L', 'S'], key).toContain(SETTINGS_REGISTRY[key].policy);
    expect(SETTINGS_REGISTRY['hosts.watchPollSeconds'].policy).toBe('R');
  });

  it('writes policy-S keys only through their owners (AC 5, AC 25)', () => {
    expect(SETTINGS_REGISTRY['runtimes.codex']).toMatchObject({
      policy: 'S',
      writtenBy: 'runtimes.setFlag',
    });
    expect(SETTINGS_REGISTRY['onboarding.completedAt'].writtenBy).toBe('onboarding.complete');
    for (const key of SETTING_KEYS.filter((k) => k.startsWith('guardrails.limits.'))) {
      expect(SETTINGS_REGISTRY[key]).toMatchObject({
        policy: 'S',
        writtenBy: 'guardrails.setLimits',
      });
    }
    expect(SETTINGS_REGISTRY['guardrails.denylistExtra'].policy).toBe('L');
  });
});

describe('settings value schemas', () => {
  it('rejects out-of-range values and removed keys (AC 2, AC 20)', () => {
    expect(valid('fontSize', 16)).toBe(false);
    expect(valid('fontSize', 15)).toBe(true);
    expect(isSettingKey('nope')).toBe(false);
    expect(isSettingKey('telemetry')).toBe(false);
    expect(valid('hosts.maxOfflineHours', 0)).toBe(false);
    expect(valid('computer.desktop.typeDelayMs', 51)).toBe(false);
    expect(valid('computer.desktop.typeDelayMs', 50)).toBe(true);
    expect(valid('computer.frames.retentionDays', 0)).toBe(true);
    expect(valid('terminal.scrollback', 999)).toBe(false);
  });

  it('accepts only loopback http for the crash endpoint and is off by default (AC 23)', () => {
    expect(resolveDefault('diagnostics.crashUpload.enabled', posix)).toBe(false);
    expect(valid('diagnostics.crashUpload.endpoint', 'http://sentry.example.com/1')).toBe(false);
    expect(valid('diagnostics.crashUpload.endpoint', 'http://127.0.0.1:9000/1')).toBe(true);
    expect(valid('diagnostics.crashUpload.endpoint', 'https://k@o1.ingest.sentry.io/2')).toBe(true);
    expect(valid('diagnostics.crashUpload.endpoint', '')).toBe(true);
  });

  it('validates paths, origins, hours, time zones and nullable limits', () => {
    expect(valid('workspaceFolder', '~/Koda')).toBe(false);
    expect(valid('workspaceFolder', '/srv/koda')).toBe(true);
    expect(valid('workspaceFolder', 'D:\\Koda')).toBe(true);
    expect(valid('remote.publicOrigin', 'https://koda.example.com:8443')).toBe(true);
    expect(valid('remote.publicOrigin', 'https://koda.example.com/path')).toBe(false);
    expect(valid('remote.publicOrigin', 'https://koda.example.com:70000')).toBe(false);
    expect(valid('remote.relay.url', 'http://relay.example.com')).toBe(false);
    expect(valid('notifications.doNotDisturb', { enabled: true, from: '22:30', to: '08:00' })).toBe(
      false,
    );
    expect(valid('notifications.doNotDisturb', { enabled: true, from: '08:00', to: '08:00' })).toBe(
      true,
    );
    expect(valid('timezone', 'Europe/Lisbon')).toBe(true);
    expect(valid('timezone', 'UTC')).toBe(true);
    expect(valid('timezone', 'Mars/Olympus')).toBe(false);
    expect(valid('notifications.escalateAfterMinutes', null)).toBe(true);
    expect(valid('notifications.escalateAfterMinutes', 61)).toBe(false);
    expect(valid('storage.workspaceLimitBytes', 2 ** 30 - 1)).toBe(false);
    expect(valid('git.branchPrefix', 'feat/')).toBe(true);
    expect(valid('git.branchPrefix', 'has space')).toBe(false);
    expect(
      valid(
        'guardrails.denylistExtra',
        Array.from({ length: 201 }, () => '**/x'),
      ),
    ).toBe(false);
    expect(valid('workspace.leadAgentId', 'agt_01J9Z8Y7X6W5V4T3S2R1Q0P9N8')).toBe(true);
    expect(valid('workspace.leadAgentId', 'cnv_01J9Z8Y7X6W5V4T3S2R1Q0P9N8')).toBe(false);
  });

  it('checks shortcut overrides for known ids and key grammar', () => {
    expect(valid('shortcuts.overrides', { 'new-chat': ['mod', 'shift', 'N'] })).toBe(true);
    expect(valid('shortcuts.overrides', { 'new-chat': [] })).toBe(true);
    expect(valid('shortcuts.overrides', { 'no-such': ['mod', 'N'] })).toBe(false);
    expect(valid('shortcuts.overrides', { 'new-chat': ['N', 'mod'] })).toBe(false);
  });
});

describe('resolveDefault', () => {
  it('derives first-run values from the machine (§5.1)', () => {
    expect(resolveDefault('locale', posix)).toBe('pt-BR');
    expect(resolveDefault('locale', windows)).toBe('en');
    expect(resolveDefault('locale', { ...windows, systemLanguages: ['fr-FR'] })).toBe('en');
    expect(resolveDefault('agentLocale', posix)).toBe('pt-BR');
    expect(resolveDefault('reduceMotion', posix)).toBe(true);
    expect(resolveDefault('timeFormat', posix)).toBe('24h');
    expect(resolveDefault('timeFormat', windows)).toBe('12h');
    expect(resolveDefault('theme', posix)).toBe('system');
    expect(resolveDefault('launchAtLogin', posix)).toBe(false);
  });

  it('puts the default folders under the home directory', () => {
    expect(resolveDefault('workspaceFolder', posix)).toBe('/home/ana/Koda');
    expect(resolveDefault('git.worktreePath', posix)).toBe('/home/ana/Koda/worktrees');
    expect(resolveDefault('git.projectsFolder', windows)).toBe('C:\\Users\\ana\\Koda\\projects');
  });
});

describe('registry groups', () => {
  it('declares every key in exactly one group file', () => {
    const general = Object.keys(GENERAL_SETTINGS);
    const engine = Object.keys(ENGINE_SETTINGS);
    expect(general.filter((key) => engine.includes(key))).toEqual([]);
    expect(general.length + engine.length).toBe(Object.keys(SETTINGS_REGISTRY).length);
  });
});
