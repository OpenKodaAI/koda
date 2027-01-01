/**
 * Browser and computer use (L23). The packages of M9 fill the folder: `browser`, `session`,
 * `frames`, `tools` and `profiles`. The driver process is `src/driver`.
 */
export type * from './ports';
export type * from './browser/ports';
export { createBrowserEngine, type Browser, type EngineDeps } from './browser/engine';
export { findChannel } from './browser/channels';
export { startsOnce } from './browser/first-start';
export { createInstaller, type BrowserInstaller } from './browser/install';
export { createProfileFolders } from './browser/profile-folder';
export { programOf } from './browser/profile-lock';
export { loadChromium, pinnedRevision } from './browser/vendor';
export { createProfiles, type Profiles } from './profiles';
export * from './frames';
export * from './session';
export * from './desktop';
export { createDeskPlatform, type DeskPipe } from './desk';
export * from './takeover';
export * from './tools';
export * from './vault';
