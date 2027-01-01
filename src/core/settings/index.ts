/** Settings, profile and first run (L26): the registry-validated settings store and its RPC facade. */
export { createProfileStore } from './profile';
export type { ShortcutHold } from './global-shortcuts';
export { settingsImportSanitizer } from './import-sanitizer';
export { createLanguages, type Languages } from './languages';
export { createSettings, type SettingsDeps, type SettingsService } from './service';
export { createGitConfig, withFullName } from './host-sources';
export { localBuildInfo } from './build-info';
export { NO_AGENTS, NO_CONVERSATIONS, NO_ACTIVE_RUNS } from './placeholders';
export type * from './ports';
export { LEGACY_IMPORTED_META } from './review-store';
