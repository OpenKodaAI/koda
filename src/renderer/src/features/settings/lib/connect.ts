import { applyPreferenceSettings, connectPreferences } from '@/shared/preferences';
import { coreSettingsWriter, watchSettings } from './core-settings';
import { applySettings, connectSettingsStore } from './settings-store';

/**
 * Makes `usePreferences` and `useSettingsStore` projections of `settings.all` (L30 §5.9 rows 21
 * and 32): their writes go to `settings.set`, and every value of the cached query (boot seed,
 * feed refetch, rollback) is projected back. Returns the disconnect.
 */
export function connectSettingsProjection(): () => void {
  connectPreferences(coreSettingsWriter);
  connectSettingsStore(coreSettingsWriter);
  const stop = watchSettings((values) => {
    applyPreferenceSettings(values);
    applySettings(values);
  });
  return () => {
    stop();
    connectPreferences(undefined);
    connectSettingsStore(undefined);
  };
}
