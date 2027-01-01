import type { Clock, Logger } from '../kernel';
import type { ChangeFeed, Db, KernelMeta } from '../db';
import type {
  ActiveRuns,
  AgentDirectory,
  AppFolders,
  Conversations,
  EmitEvent,
  HostCalls,
  SettingChange,
  SettingsCoveredWrites,
} from './ports';
import type { GlobalShortcuts } from './global-shortcuts';
import type { ProfileStore } from './profile';
import type { SettingsStore } from './store';
import type { EnvBase } from './values';

/** What every part of the settings module shares (built once by `createSettings`). */
export interface SettingsContext {
  db: Db;
  feed: ChangeFeed;
  meta: KernelMeta;
  clock: Clock;
  logger: Logger;
  emit: EmitEvent;
  host: HostCalls;
  activeRuns: ActiveRuns;
  agents: AgentDirectory;
  conversations: Conversations;
  folders: AppFolders;
  platform: string;
  store: SettingsStore;
  profiles: ProfileStore;
  /** The machine's defaults environment; also creates the profile on the first boot. */
  base(): Promise<EnvBase>;
  listeners: Set<(change: SettingChange) => void>;
  globals: GlobalShortcuts;
  /** M's covered writes for `guardrails.*` (compose); absent in unit tests. */
  covered?: SettingsCoveredWrites | undefined;
}
