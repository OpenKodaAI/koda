/** The UI-phase `persist` keys of L30 §5.10. */
export const LEGACY_KEYS = {
  preferences: 'koda.preferences',
  settings: 'koda.settings',
  sidebar: 'koda.sidebar',
} as const;

/** What `settings.importLegacy` takes: each key's parsed `state` (L30 §5.10.1). */
export interface LegacyImportInput {
  preferences?: unknown;
  settings?: unknown;
}

export type LegacyImportOutcome = 'none' | 'imported' | 'kept';

/** The `state` of a zustand `persist` blob; an unparsable value is sent as-is (Core: `invalid`). */
function readState(storage: Storage, key: string): { found: boolean; state?: unknown } {
  const raw = storage.getItem(key);
  if (raw === null) return { found: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    const state =
      typeof parsed === 'object' && parsed !== null && 'state' in parsed
        ? (parsed as { state: unknown }).state
        : parsed;
    return { found: true, state };
  } catch {
    return { found: true, state: raw };
  }
}

/**
 * The renderer path of the legacy settings import (L30 §5.10.1, web build and development
 * profiles): one `settings.importLegacy` carrying both keys, then both keys deleted after the
 * answer (applied or `alreadyImported`). Neither key present: no call. A failed call keeps the
 * keys for the next window load (the import is idempotent).
 */
export async function importLegacySettings(
  storage: Storage,
  importLegacy: (input: LegacyImportInput) => Promise<unknown>,
): Promise<LegacyImportOutcome> {
  const preferences = readState(storage, LEGACY_KEYS.preferences);
  const settings = readState(storage, LEGACY_KEYS.settings);
  if (!preferences.found && !settings.found) return 'none';
  const input: LegacyImportInput = {};
  if (preferences.found) input.preferences = preferences.state;
  if (settings.found) input.settings = settings.state;
  try {
    await importLegacy(input);
  } catch {
    return 'kept';
  }
  storage.removeItem(LEGACY_KEYS.preferences);
  storage.removeItem(LEGACY_KEYS.settings);
  return 'imported';
}
