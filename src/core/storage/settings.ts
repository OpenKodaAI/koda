import { sep } from 'node:path';
import { SETTINGS_REGISTRY, resolveDefault } from '@koda/contracts/settings';
import type { SettingsRepository } from '../db';
import type { StorageSettings } from './ports';

/**
 * The L26 keys storage reads, from the workspace settings rows with their registry defaults:
 * `backup.auto` (true), `backup.keep` (1–30, default 7), `storage.workspaceLimitBytes` (unlimited)
 * and `workspaceFolder` (`~/Koda`).
 */
export function storageSettings(
  repo: Pick<SettingsRepository, 'get'>,
  homeDir: () => Promise<string>,
): StorageSettings {
  let defaultFolder: string | undefined;
  function workspaceFolderSync() {
    const value = repo.get('workspaceFolder');
    return typeof value === 'string' && value.length > 0 ? value : defaultFolder;
  }
  return {
    workspaceFolderSync,
    workspaceLimitBytes() {
      const key = 'storage.workspaceLimitBytes';
      const value = SETTINGS_REGISTRY[key].schema.safeParse(repo.get(key));
      return value.success ? value.data : null;
    },
    backupAuto() {
      const value = repo.get('backup.auto');
      return typeof value === 'boolean' ? value : true;
    },
    backupKeep() {
      const value = repo.get('backup.keep');
      return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 30
        ? value
        : 7;
    },
    async workspaceFolder() {
      const current = workspaceFolderSync();
      if (current) return current;
      defaultFolder = resolveDefault('workspaceFolder', {
        homeDir: await homeDir(),
        pathSeparator: sep === '\\' ? '\\' : '/',
        systemLanguages: [],
        osReducedMotion: false,
        firstRunLocale: 'en',
        locale: 'en',
      });
      return defaultFolder;
    },
  };
}
