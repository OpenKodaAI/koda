import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { LEGACY_KEYS, importLegacySettings, runCommand } from '@/services';
import { BOOT_KEY, preferenceDefaults, useDates, usePreferences } from '@/shared/preferences';
import { act, renderHook } from '@testing-library/react';
import { connectSettingsProjection } from './connect';
import { settingsDefaults, useSettingsStore } from './settings-store';
import { useSave } from './use-save';

let harness: Harness;
let disconnect: () => void;

async function start(params = 'live=off'): Promise<Harness> {
  harness = createHarness({ target: 'web', params });
  setDataLayerForTests(harness.layer);
  disconnect = connectSettingsProjection();
  await vi.advanceTimersByTimeAsync(0);
  return harness;
}

const settingsWrites = () =>
  harness.calls.filter((call) => call.path.startsWith('settings.') && call.path !== 'settings.all');

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  usePreferences.setState({ ...preferenceDefaults });
  useSettingsStore.setState({ ...settingsDefaults, loaded: false, lastSaved: undefined });
});

afterEach(() => {
  disconnect();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
  localStorage.clear();
});

describe('settings projection (L30 §5.9 rows 21 and 32)', () => {
  it('projects settings.all from the boot seed into both stores', async () => {
    harness = createHarness({ target: 'web', params: 'live=off&theme=light&lang=pt-BR' });
    setDataLayerForTests(harness.layer);
    harness.core.state.settings.set('git.branchPrefix', 'feat/');
    disconnect = connectSettingsProjection();
    await vi.advanceTimersByTimeAsync(0);
    expect(usePreferences.getState()).toMatchObject({ theme: 'light', locale: 'pt-BR' });
    expect(useSettingsStore.getState()).toMatchObject({
      loaded: true,
      branchPrefix: 'feat/',
      workspaceFolder: '/home/you/Koda',
    });
  });

  it('projects persisted backup policy and writes only the changed keys', async () => {
    await start();
    await runCommand('settings.set', { key: 'backup.keep', value: 13 });
    await vi.advanceTimersByTimeAsync(250);
    const settings = useSettingsStore.getState();
    expect(settings.backupRetention).toBe(13);
    settings.update('automaticBackups', { automaticBackups: false });
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.core.state.settings.get('backup.auto')).toBe(false);
    expect(harness.core.state.settings.get('backup.keep')).toBe(13);
  });

  it('R5400: changes the times on the screens with the settings', async () => {
    await start();
    const { result } = renderHook(() => useDates());
    const at = '2026-12-24T23:30:00Z';
    await act(async () => {
      await runCommand('settings.set', { key: 'timezone', value: 'Asia/Tokyo' });
      await runCommand('settings.set', { key: 'timeFormat', value: '24h' });
      await runCommand('settings.set', { key: 'dateFormat', value: 'dmy' });
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(result.current.dateTime(at)).toBe('25/12/2026, 08:30');
  });

  it('makes no settings command just by loading', async () => {
    await start();
    expect(settingsWrites()).toEqual([]);
  });

  it('writes a preference with settings.set and shows it at once', async () => {
    await start();
    usePreferences.getState().set({ theme: 'light', fontSize: 14 });
    expect(usePreferences.getState().theme).toBe('light');
    await vi.advanceTimersByTimeAsync(0);
    expect(settingsWrites().map((call) => call.input)).toEqual([
      expect.objectContaining({ key: 'theme', value: 'light' }),
      expect.objectContaining({ key: 'fontSize', value: 14 }),
    ]);
    expect(harness.core.state.setting('theme')).toBe('light');
    expect(JSON.parse(localStorage.getItem(BOOT_KEY) ?? '{}')).toMatchObject({
      theme: 'light',
      fontSize: 14,
      v: 1,
    });
  });

  it('writes one notifications.<name> key per changed toggle', async () => {
    await start();
    const { notifications } = usePreferences.getState();
    usePreferences.getState().set({ notifications: { ...notifications, sounds: true } });
    await vi.advanceTimersByTimeAsync(0);
    expect(settingsWrites().map((call) => call.input)).toEqual([
      expect.objectContaining({ key: 'notifications.sounds', value: true }),
    ]);
  });

  it('snaps a failed write back and shows one toast', async () => {
    await start('live=off&fail=settings.set');
    usePreferences.getState().set({ density: 'compact' });
    expect(usePreferences.getState().density).toBe('compact');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(usePreferences.getState().density).toBe('comfortable');
    expect(harness.toasts).toHaveLength(1);
  });

  it.each([
    ['live=off&fail=settings.set', undefined],
    ['live=off', 'row'],
  ])('R4747: "Saved" shows once the Core has stored the value (%s)', async (params, saved) => {
    await start(params);
    const { result } = renderHook(() => useSave());
    const { notifications } = usePreferences.getState();
    const ticks: (string | undefined)[] = [];
    const stop = useSettingsStore.subscribe((state) => ticks.push(state.lastSaved?.id));
    result.current.preferences('row', { notifications: { ...notifications, sounds: true } });
    result.current.settings('row', { badge: false });
    expect(ticks.filter(Boolean)).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    stop();
    expect([...new Set(ticks.filter(Boolean))]).toEqual(saved ? [saved] : []);
  });

  it('writes Do Not Disturb as one value and the git keys under git.*', async () => {
    await start();
    useSettingsStore.getState().update('dnd', { doNotDisturb: true });
    useSettingsStore.getState().update('git', { branchPrefix: 'wip/' });
    await vi.advanceTimersByTimeAsync(0);
    expect(useSettingsStore.getState().lastSaved?.id).toBe('git');
    expect(settingsWrites().map((call) => call.input)).toEqual([
      expect.objectContaining({
        key: 'notifications.doNotDisturb',
        value: { enabled: true, from: '22:00', to: '08:00' },
      }),
      expect.objectContaining({ key: 'git.branchPrefix', value: 'wip/' }),
    ]);
    expect(harness.core.state.setting('git.branchPrefix')).toBe('wip/');
  });

  it('follows a change made elsewhere through the change feed', async () => {
    await start();
    await runCommand('settings.set', { key: 'chatWidth', value: 'wide' });
    await vi.advanceTimersByTimeAsync(200);
    expect(usePreferences.getState().chatWidth).toBe('wide');
  });

  it('reset sends settings.reset for the projected keys', async () => {
    await start();
    useSettingsStore.getState().reset();
    usePreferences.getState().reset();
    await vi.advanceTimersByTimeAsync(0);
    const resets = harness
      .callsTo('settings.reset')
      .map((call) => call.input as { keys: string[] });
    expect(resets).toHaveLength(2);
    expect(resets[0]?.keys).toEqual(expect.arrayContaining(['git.branchPrefix', 'landingPage']));
    expect(resets[1]?.keys).toEqual(expect.arrayContaining(['theme', 'notifications.sounds']));
  });

  it('L30 AC 16: the first load imports both legacy keys with one call and projects the result', async () => {
    const persisted = (state: unknown) => JSON.stringify({ state, version: 0 });
    localStorage.setItem(LEGACY_KEYS.preferences, persisted({ theme: 'light' }));
    localStorage.setItem(LEGACY_KEYS.settings, persisted({ branchPrefix: 'feat/' }));
    await start();
    await importLegacySettings(localStorage, (input) => runCommand('settings.importLegacy', input));
    await vi.advanceTimersByTimeAsync(200);
    expect(settingsWrites().map((call) => call.path)).toEqual(['settings.importLegacy']);
    expect(localStorage.getItem(LEGACY_KEYS.preferences)).toBeNull();
    expect(localStorage.getItem(LEGACY_KEYS.settings)).toBeNull();
    expect(usePreferences.getState().theme).toBe('light');
    expect(useSettingsStore.getState().branchPrefix).toBe('feat/');
  });
});

it('L15 AC 18: Labs defaults off and only writes the explicit MCP Apps toggle', async () => {
  await start();
  expect(useSettingsStore.getState().mcpApps).toBe(false);
  useSettingsStore.getState().update('mcpApps', { mcpApps: true });
  await vi.advanceTimersByTimeAsync(250);
  expect(harness.core.state.settings.get('labs.mcpApps')).toBe(true);
  expect(settingsWrites()).toHaveLength(1);
});
