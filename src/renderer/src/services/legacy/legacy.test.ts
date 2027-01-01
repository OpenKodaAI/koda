import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureId } from '../mock-core';
import { createHarness } from '../data/test-harness';
import { LEGACY_KEYS, importLegacySettings } from './local-storage';
import { migrateSidebarV1, sidebarV1Commands, type SidebarCommand } from './sidebar-v1';

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

const persist = (state: unknown) => JSON.stringify({ state, version: 0 });

describe('legacy settings import, renderer path (L30 §5.10.1)', () => {
  it('L30 AC 16: with both keys present, one settings.importLegacy carrying both, no other settings command, then both keys deleted', async () => {
    const h = createHarness({ target: 'web' });
    await vi.advanceTimersByTimeAsync(0);
    localStorage.setItem(LEGACY_KEYS.preferences, persist({ theme: 'light', telemetry: true }));
    localStorage.setItem(
      LEGACY_KEYS.settings,
      persist({ branchPrefix: 'feat/', badge: true, permissionMode: 'full-access' }),
    );
    const outcome = await importLegacySettings(localStorage, (input) =>
      h.layer.runCommand('settings.importLegacy', input),
    );
    expect(outcome).toBe('imported');
    const settingsCommands = h.calls.filter(
      (call) => call.path.startsWith('settings.') && call.path !== 'settings.all',
    );
    expect(settingsCommands.map((call) => call.path)).toEqual(['settings.importLegacy']);
    expect(settingsCommands[0]?.input).toMatchObject({
      preferences: { theme: 'light', telemetry: true },
      settings: { branchPrefix: 'feat/', badge: true, permissionMode: 'full-access' },
    });
    expect(localStorage.getItem(LEGACY_KEYS.preferences)).toBeNull();
    expect(localStorage.getItem(LEGACY_KEYS.settings)).toBeNull();

    // The mock applied what L30 §5.10.1 says: theme and the branch prefix; the rest skipped.
    expect(h.core.state.setting('theme')).toBe('light');
    expect(h.core.state.setting('git.branchPrefix')).toBe('feat/');
    expect(h.core.state.legacyReview.get('permissionMode')).toBe('full-access');
    expect(h.core.state.setting('permissionMode')).toBe('ask');
  });

  it('L30 AC 16: with neither key present, no call', async () => {
    const run = vi.fn(() => Promise.resolve());
    expect(await importLegacySettings(localStorage, run)).toBe('none');
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps the keys when the call fails (retried next load)', async () => {
    localStorage.setItem(LEGACY_KEYS.preferences, persist({ theme: 'light' }));
    const outcome = await importLegacySettings(localStorage, () =>
      Promise.reject(new Error('down')),
    );
    expect(outcome).toBe('kept');
    expect(localStorage.getItem(LEGACY_KEYS.preferences)).not.toBeNull();
  });
});

describe('koda.sidebar v1 → v2 (L30 §5.10)', () => {
  const v1 = {
    sections: [{ id: 'agents', items: [] }],
    expanded: { 'repo:web': true as const },
    pinned: { 'conversation:launch': true as const, 'repo:web': true as const },
    muted: { 'conversation:dm-rune': true as const },
    archived: { 'conversation:dm-echo': true as const, 'conversation:gone': true as const },
    readOverride: { 'dm-nova': 'read' as const },
    unreadOnly: true,
  };
  const resolve = (id: string) =>
    ['launch', 'dm-rune', 'dm-echo', 'dm-nova'].includes(id) ? fixtureId('cnv', id) : undefined;

  it('L30 AC 17: a pinned, a muted, an archived and a read-overridden conversation give four commands once and a v2 without the flags', async () => {
    const h = createHarness({ target: 'web' });
    await vi.advanceTimersByTimeAsync(0);
    const sent: SidebarCommand[] = [];
    const v2 = await migrateSidebarV1(v1, resolve, (command) => {
      sent.push(command);
      return h.layer.runCommand(command.path, command.input);
    });
    expect(sent).toEqual([
      { path: 'conversations.update', input: { id: fixtureId('cnv', 'launch'), pinned: true } },
      { path: 'conversations.update', input: { id: fixtureId('cnv', 'dm-rune'), muted: true } },
      { path: 'conversations.archive', input: { id: fixtureId('cnv', 'dm-echo') } },
      { path: 'conversations.markRead', input: { id: fixtureId('cnv', 'dm-nova') } },
    ]);
    for (const path of [
      'conversations.update',
      'conversations.archive',
      'conversations.markRead',
    ]) {
      expect(h.callsTo(path).length).toBe(path === 'conversations.update' ? 2 : 1);
    }
    expect(v2).toEqual({
      sections: v1.sections,
      expanded: v1.expanded,
      unreadOnly: true,
      repoFlags: { pinned: { 'repo:web': true }, archived: {} },
    });
    expect(Object.keys(v2)).not.toContain('pinned');
    expect(h.core.state.conversation(fixtureId('cnv', 'dm-echo')).status).toBe('archived');
    expect(h.core.state.conversation(fixtureId('cnv', 'dm-rune')).muted).toBe(true);
  });

  it('drops failing commands and still returns v2', async () => {
    const v2 = await migrateSidebarV1(v1, resolve, () => Promise.reject(new Error('x')));
    expect(v2.unreadOnly).toBe(true);
  });

  it('ignores conversations the Core does not know', () => {
    expect(sidebarV1Commands({ pinned: { 'conversation:gone': true } }, resolve)).toEqual([]);
  });
});
