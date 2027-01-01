import { isContractProcedure } from '@orpc/contract';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { isValidTopic } from '../topics';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import type { Principal } from '../principal';
import {
  AppAboutSchema,
  OnboardingCompleteInputSchema,
  RevealPathInputSchema,
  SetShortcutInputSchema,
  SettingsAllSchema,
  SettingsSetInputSchema,
  settingsContract,
  settingsMeta,
  type SettingsAll,
} from './settings';

const device = 'device:dev_01J9Z8Y7X6W5V4T3S2R1Q0P9N8' as Principal;
const KEY = '01J9Z8Y7X6W5V4T3S2R1Q0P9N8';

function procedurePaths(router: object, prefix = ''): string[] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isContractProcedure(value)) return [path];
    return typeof value === 'object' && value !== null ? procedurePaths(value, path) : [];
  });
}

const metaOf = (path: string): ProcedureMeta => {
  const m = (settingsMeta as Record<string, ProcedureMeta>)[path];
  if (!m) throw new Error(`no meta for ${path}`);
  return m;
};

describe('settings contract (L26 §3)', () => {
  it('declares the 16 M1 procedures, each with metadata, and no M4 one', () => {
    const paths = procedurePaths(settingsContract).sort();
    expect(paths).toHaveLength(16);
    expect(paths).toEqual(Object.keys(settingsMeta).sort());
    expect(paths).not.toContain('profile.setAvatar');
    expect(paths).not.toContain('app.storageStats');
  });

  it('tags access as L26 §3 says, with a scope on every non-local procedure', () => {
    const localOnly = [
      'profile.update',
      'profile.clearAvatar',
      'onboarding.complete',
      'app.revealPath',
      'app.chooseFolder',
      'settings.importLegacy',
      'settings.legacyReview',
      'settings.dismissLegacyReview',
    ];
    for (const [path, m] of Object.entries(settingsMeta) as [string, ProcedureMeta][]) {
      expect(m.access, path).toBe(localOnly.includes(path) ? 'local-only' : 'remote-allowed');
      if (m.access !== 'local-only') expect(m.scope, path).toBeDefined();
      expect(m.since).toBe('0.2');
      for (const topic of resolveMeta(m).topics({})) expect(isValidTopic(topic)).toBe(true);
    }
    expect(metaOf('onboarding.status').scope).toBe('read');
    expect(metaOf('settings.all').scope).toBe('read');
  });

  it('marks no L26 procedure sensitive: none carries a secret', () => {
    for (const m of Object.values(settingsMeta) as ProcedureMeta[]) {
      expect(resolveMeta(m).sensitive).toBe(false);
    }
  });

  it('makes settings.set local-only for policy-L keys only (AC 5, AC 20, AC 23)', () => {
    const accessFor = resolveMeta(metaOf('settings.set')).accessFor;
    if (!accessFor) throw new Error('settings.set needs accessFor');
    const tag = (key: string) => accessFor({ key, value: true }, undefined, device);
    expect(tag('launchAtLogin')).toBe('local-only');
    expect(tag('hosts.maxOfflineHours')).toBe('local-only');
    expect(tag('diagnostics.crashUpload.enabled')).toBe('local-only');
    expect(tag('theme')).toBe('remote-allowed');
    expect(tag('runtimes.codex')).toBe('remote-allowed');
    expect(tag('nope')).toBe('remote-allowed');
  });

  it('makes settings.reset local-only when any key is (AC 25)', () => {
    const accessFor = resolveMeta(metaOf('settings.reset')).accessFor;
    if (!accessFor) throw new Error('settings.reset needs accessFor');
    expect(accessFor({ keys: ['theme', 'launchAtLogin'] }, undefined, device)).toBe('local-only');
    expect(accessFor({ keys: ['theme', 'locale'] }, undefined, device)).toBe('remote-allowed');
    expect(accessFor({}, undefined, device)).toBe('remote-allowed');
  });

  it('parses inputs with the L26 limits', () => {
    const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
      schema.safeParse(value).success;
    expect(ok(SettingsSetInputSchema, { key: 'theme', value: 'dark' })).toBe(true);
    expect(ok(SettingsSetInputSchema, { key: 'theme', value: null })).toBe(true);
    expect(ok(SettingsSetInputSchema, { key: 'theme' })).toBe(false);
    expect(ok(SettingsSetInputSchema, { key: 'theme', value: 'dark', extra: 1 })).toBe(false);
    expect(ok(OnboardingCompleteInputSchema, { skipped: false })).toBe(false);
    expect(ok(OnboardingCompleteInputSchema, { skipped: false, idempotencyKey: KEY })).toBe(true);
    expect(ok(SetShortcutInputSchema, { id: 'new-chat', keys: null })).toBe(true);
    expect(ok(SetShortcutInputSchema, { id: 'new-chat', keys: ['mod', 'Q'], replace: true })).toBe(
      true,
    );
    expect(ok(RevealPathInputSchema, { which: 'logs' })).toBe(true);
    expect(ok(RevealPathInputSchema, { which: 'notices' })).toBe(true);
    expect(ok(RevealPathInputSchema, { which: 'notices', path: '/etc' })).toBe(false);
    expect(ok(RevealPathInputSchema, { which: '/etc' })).toBe(false);
    const agentId = 'agt_01JF0000000000000000000000';
    expect(ok(RevealPathInputSchema, { which: 'agentOutput', agentId })).toBe(true);
    expect(ok(RevealPathInputSchema, { which: 'agentOutput' })).toBe(false);
    expect(ok(RevealPathInputSchema, { which: 'agentOutput', agentId, path: '/etc' })).toBe(false);
    expect(ok(RevealPathInputSchema, { which: 'logs', agentId })).toBe(false);
  });

  it('types settings.all per scope from the registry', () => {
    expectTypeOf<SettingsAll['device']['theme']>().toEqualTypeOf<'dark' | 'light' | 'system'>();
    expectTypeOf<SettingsAll['workspace']['launchAtLogin']>().toEqualTypeOf<boolean>();
    const shape = SettingsAllSchema.shape;
    expect(Object.keys(shape.device.shape)).toContain('locale');
    expect(Object.keys(shape.workspace.shape)).toContain('agentLocale');
    expect(Object.keys(shape.workspace.shape)).not.toContain('locale');
  });

  it('lets app.about answer a device with version and contractVersion only (AC 27)', () => {
    expect(AppAboutSchema.safeParse({ version: '0.2.0', contractVersion: '0.2.0' }).success).toBe(
      true,
    );
  });

  it('asks for manage per key: device keys need any scope, workspace and unknown keys manage (L26 §5.1)', () => {
    const set = resolveMeta(metaOf('settings.set'));
    const reset = resolveMeta(metaOf('settings.reset'));
    expect(set.scope).toBe('read');
    expect(set.scopeFor?.({ key: 'theme', value: 'dark' }, device)).toBe('read');
    expect(set.scopeFor?.({ key: 'agentLocale', value: 'en' }, device)).toBe('manage');
    expect(set.scopeFor?.({ key: 'no.such.key', value: 1 }, device)).toBe('manage');
    expect(reset.scopeFor?.({}, device)).toBe('read');
    expect(reset.scopeFor?.({ keys: ['theme', 'density'] }, device)).toBe('read');
    expect(reset.scopeFor?.({ keys: ['theme', 'agentLocale'] }, device)).toBe('manage');
    expect(resolveMeta(metaOf('settings.setShortcut')).scope).toBe('read');
    for (const path of ['settings.set', 'settings.reset', 'settings.setShortcut'])
      expect(resolveMeta(metaOf(path)).allowedAtCriticalDisk, path).toBe(true);
  });
});
