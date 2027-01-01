import { useCallback, useMemo } from 'react';
import { useCommand, useQuery } from '@/services';
import { flattenSettings } from './core-settings';
import { useSettingsStore } from './settings-store';

/**
 * Settings read from `settings.all` and written one at a time. Nothing changes on screen before
 * the Core has stored it, because these rows decide what agents may do.
 */
export function useSettingValues() {
  const query = useQuery('settings.all', {});
  const { run, error } = useCommand('settings.set');
  const markSaved = useSettingsStore((state) => state.markSaved);
  const values = useMemo(
    () => (query.data ? flattenSettings(query.data) : undefined),
    [query.data],
  );
  const write = useCallback(
    async (rowId: string, key: string, value: unknown) => {
      const saved = (await run({ key, value: value as never })) !== undefined;
      if (saved) markSaved(rowId);
      return saved;
    },
    [run, markSaved],
  );
  const number = (key: string) => {
    const value = values?.[key];
    return typeof value === 'number' ? value : undefined;
  };
  const list = (key: string) => {
    const value = values?.[key];
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : undefined;
  };
  return { query, values, number, list, write, error };
}
