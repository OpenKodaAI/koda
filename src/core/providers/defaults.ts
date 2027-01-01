import * as z from 'zod';
import type { SettingsRepository } from '../db';
import type { ProviderSettings } from './ports';

/** L26 `providers.testTimeoutSeconds` from the settings table (registry default 20). */
export function settingsOverRepo(settings: SettingsRepository): ProviderSettings {
  const Seconds = z.number().int().min(5).max(60);
  return {
    testTimeoutSeconds() {
      const parsed = Seconds.safeParse(settings.get('providers.testTimeoutSeconds'));
      return parsed.success ? parsed.data : 20;
    },
  };
}
