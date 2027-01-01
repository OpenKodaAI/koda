/** `updates.*` (L29 §3): main holds the updater, and the Core is where a screen or a phone asks. */
export type * from './ports';
export { createUpdates, noUpdater, type UpdatesModule } from './service';
