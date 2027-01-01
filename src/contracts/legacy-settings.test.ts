import { describe, expect, it } from 'vitest';
import {
  LEGACY_PREFERENCES_DEFAULTS,
  LEGACY_PREFERENCES_MAP,
  LEGACY_SETTINGS_DEFAULTS,
  LEGACY_SETTINGS_MAP,
} from './legacy-settings';
import { isSettingKey } from './settings';

function fieldPaths(value: object, prefix = ''): string[] {
  return Object.entries(value).flatMap(([key, inner]: [string, unknown]) =>
    typeof inner === 'object' && inner !== null && !Array.isArray(inner) && key === 'notifications'
      ? fieldPaths(inner, `${key}.`)
      : [`${prefix}${key}`],
  );
}

describe('legacy settings import table (L30 §5.10.1)', () => {
  it('maps every UI-phase field, and only those', () => {
    expect(fieldPaths(LEGACY_PREFERENCES_DEFAULTS).sort()).toEqual(
      Object.keys(LEGACY_PREFERENCES_MAP).sort(),
    );
    expect(Object.keys(LEGACY_SETTINGS_DEFAULTS).sort()).toEqual(
      Object.keys(LEGACY_SETTINGS_MAP).sort(),
    );
  });

  it('targets registry keys only, and has no target for never/unknown fields', () => {
    for (const field of [
      ...Object.values(LEGACY_PREFERENCES_MAP),
      ...Object.values(LEGACY_SETTINGS_MAP),
    ]) {
      if (field.rule === 'never' || field.rule === 'unknown') {
        expect(field.target).toBeUndefined();
      } else {
        expect(isSettingKey(field.target ?? '')).toBe(true);
      }
    }
  });

  it('never imports telemetry or launchAtLogin and reviews what decides where agents write (AC 22)', () => {
    expect(LEGACY_PREFERENCES_MAP.telemetry?.rule).toBe('unknown');
    expect(LEGACY_SETTINGS_MAP.launchAtLogin?.rule).toBe('never');
    expect(LEGACY_SETTINGS_MAP.storeLocally?.rule).toBe('unknown');
    for (const field of ['permissionMode', 'workspaceFolder', 'worktreePath']) {
      expect(LEGACY_SETTINGS_MAP[field]?.rule).toBe('review');
    }
    expect(LEGACY_SETTINGS_MAP.badge?.target).toBe('notifications.badge');
    expect(LEGACY_SETTINGS_DEFAULTS.badge).toBe(true);
    expect(LEGACY_PREFERENCES_DEFAULTS.theme).toBe('dark');
  });
});
