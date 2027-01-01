import { useMemo } from 'react';
import { usePreferences, type AppPreferences } from '@/shared/preferences';
import { useSettingsStore, type SettingsValues } from './settings-store';

/** Apply a change, and flash the row's "Saved" tick once it is stored (L26 §4.2). */
export function useSave() {
  const update = useSettingsStore((s) => s.update);
  const markSaved = useSettingsStore((s) => s.markSaved);
  const setPreferences = usePreferences((s) => s.set);
  return useMemo(
    () => ({
      settings: (rowId: string, patch: Partial<SettingsValues>) => update(rowId, patch),
      preferences: (rowId: string, patch: Partial<AppPreferences>) => {
        setPreferences(patch, () => markSaved(rowId));
      },
      saved: markSaved,
    }),
    [update, markSaved, setPreferences],
  );
}
