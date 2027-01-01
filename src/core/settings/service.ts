import type { LegacyImportResult, SettingEntry } from '@koda/contracts/entities/settings';
import type { Landing, OnboardingStatus, User } from '@koda/contracts/entities/profile';
import { parseBridgeResult } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import type { SettingsAll, Shortcut } from '@koda/contracts/rpc/settings';
import type { SettingKey, SettingValue } from '@koda/contracts/settings';
import { KodaError, type Clock, type Logger } from '../kernel';
import type { ChangeFeed, CommandResult, Db, KernelMeta, WriteTx } from '../db';
import { about, chooseFolder, revealPath } from './app';
import { createBootstrap } from './bootstrap';
import type { SettingsContext } from './context';
import { setLeadAgentId } from './lead';
import { importLegacy } from './legacy-import';
import { syncLoginItem } from './login-item';
import { completeOnboarding, onboardingStatus } from './onboarding';
import type {
  ActiveRuns,
  SettingsCoveredWrites,
  AgentDirectory,
  AppFolders,
  BuildInfo,
  Conversations,
  EmitEvent,
  GitConfig,
  HostCalls,
  OsUser,
  ProfileReader,
  Settings,
} from './ports';
import { checkedProfilePatch, createProfileStore, toUser } from './profile';
import { dropFromReview, readReview } from './review-store';
import { listShortcuts, setShortcut } from './shortcuts';
import { createGlobalShortcuts, type GlobalShortcuts } from './global-shortcuts';
import { createSettingsStore, deviceOwner } from './store';
import { allSettings, readValue } from './values';
import { resetSettings, setSetting, setSettings } from './writes';

export interface SettingsDeps {
  db: Db;
  feed: ChangeFeed;
  meta: KernelMeta;
  clock: Clock;
  logger: Logger;
  emit: EmitEvent;
  host: HostCalls;
  osUser: OsUser;
  gitConfig: GitConfig;
  platform: string;
  folders: AppFolders;
  build: BuildInfo;
  agents: AgentDirectory;
  conversations: Conversations;
  activeRuns: ActiveRuns;
  /** M (L03 §5.14): signs the workspace `guardrails.*` rows; absent in unit tests. */
  covered?: SettingsCoveredWrites;
}

type About = KodaOutputs['app']['about'];

/** Everything L26 offers: the RPC facade, the `Settings` port and the `Profile` port. */
export interface SettingsService {
  settings: Settings;
  profileReader: ProfileReader;
  all(principal: Principal): Promise<SettingsAll>;
  onboardingStatus(): Promise<OnboardingStatus>;
  profile(): Promise<User>;
  set(
    input: { key: string; value: unknown },
    principal: Principal,
  ): Promise<CommandResult<{ key: string; value: unknown }>>;
  /** For the owner of keys that belong together (`remote.configure`). */
  setTogether(
    values: Readonly<Partial<Record<SettingKey, unknown>>>,
    principal: Principal,
  ): Promise<number>;
  reset(
    input: { keys?: string[] | undefined },
    principal: Principal,
  ): Promise<CommandResult<{ reset: SettingKey[] }>>;
  shortcuts(principal: Principal): Promise<Shortcut[]>;
  setShortcut(
    input: { id: string; keys: string[] | null; replace?: boolean | undefined },
    principal: Principal,
  ): Promise<CommandResult<{ shortcut: Shortcut; conflicts: string[] }>>;
  /** Main registers the keys of a global shortcut until they are released (§5.4). */
  holdShortcut: GlobalShortcuts['hold'];
  updateProfile(input: {
    name?: string | undefined;
    email?: string | null | undefined;
  }): Promise<CommandResult<User>>;
  clearAvatar(): Promise<CommandResult<User>>;
  completeOnboarding(input: { skipped: boolean }): Promise<CommandResult<{ landing: Landing }>>;
  about(principal: Principal): About;
  revealPath(input: KodaInputs['app']['revealPath']): Promise<CommandResult<{ ok: true }>>;
  chooseFolder(input: {
    purpose: 'workspace' | 'worktrees' | 'projects';
  }): Promise<CommandResult<{ path: string } | { cancelled: true }>>;
  importLegacy(input: {
    preferences?: unknown;
    settings?: unknown;
  }): Promise<CommandResult<LegacyImportResult>>;
  legacyReview(): SettingEntry[];
  dismissLegacyReview(input: { keys?: string[] | undefined }): CommandResult<{ ok: true }>;
  /** L30 §5.10.1 desktop path: reads the UI-phase blobs from main and imports them once. */
  importLegacyFromHost(): Promise<void>;
  /** L26 §5.7: re-reads the login item from main at boot (`launchAtLogin` follows an OS removal). */
  syncLoginItem(): Promise<void>;
  /** L10 §5.11: sets `workspace.leadAgentId` inside the caller's transaction. */
  setLeadAgentId(tx: WriteTx, agentId: string | null, principal: Principal): void;
}

/** The persisted `state` of a zustand `persist` blob, or `undefined` when it is not JSON. */
function persistedState(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && 'state' in parsed) return parsed.state;
    return parsed;
  } catch {
    return null;
  }
}

export function createSettings(deps: SettingsDeps): SettingsService {
  const store = createSettingsStore(deps);
  const profiles = createProfileStore(deps);
  const listeners: SettingsContext['listeners'] = new Set();
  const ctx: SettingsContext = {
    ...deps,
    store,
    profiles,
    base: createBootstrap({ ...deps, profiles }),
    listeners,
    globals: createGlobalShortcuts({ ...deps, store, listeners }),
  };

  const profileRow = async () => {
    await ctx.base();
    const row = profiles.get();
    if (!row) throw new KodaError('core.internal', { detail: 'profile row missing' });
    return row;
  };

  const writeProfile = async (
    patch: Parameters<typeof checkedProfilePatch>[1] & { clearAvatar?: boolean },
  ): Promise<CommandResult<User>> => {
    const next = checkedProfilePatch(await profileRow(), patch);
    if (patch.clearAvatar) next.avatarBlob = null;
    const changeSeq = deps.db.write((tx) => {
      profiles.update(tx, next);
      tx.afterCommit(() => deps.emit('profile.changed', {}));
      return deps.feed.append(tx, [{ topic: 'profile', entityId: 'usr_local', op: 'upsert' }]);
    });
    return { value: toUser(next), changeSeq };
  };

  const settings: Settings = {
    async get<K extends SettingKey>(key: K, principal: Principal = 'local-desktop') {
      const base = await ctx.base();
      return readValue(store, base, key, deviceOwner(principal)) as SettingValue<K>;
    },
    subscribe(listener) {
      ctx.listeners.add(listener);
      return () => ctx.listeners.delete(listener);
    },
  };

  const service: SettingsService = {
    settings,
    profileReader: {
      get: async () => {
        const row = await profileRow();
        return { id: 'usr_local', name: row.name, email: row.email };
      },
    },
    all: async (principal) => allSettings(store, await ctx.base(), deviceOwner(principal)),
    onboardingStatus: () => Promise.resolve(onboardingStatus(ctx)),
    profile: async () => toUser(await profileRow()),
    set: (input, principal) => setSetting(ctx, input, principal),
    setTogether: (values, principal) => setSettings(ctx, values, principal),
    reset: (input, principal) => resetSettings(ctx, input, principal),
    shortcuts: (principal) => listShortcuts(ctx, principal),
    setShortcut: (input, principal) => setShortcut(ctx, input, principal),
    holdShortcut: ctx.globals.hold,
    updateProfile: (input) => writeProfile(input),
    clearAvatar: () => writeProfile({ clearAvatar: true }),
    completeOnboarding: (input) => completeOnboarding(ctx, input),
    about: (principal) => about(ctx, deps.build, principal),
    revealPath: (input) => revealPath(ctx, input),
    chooseFolder: (input) => chooseFolder(ctx, input),
    importLegacy: (input) => importLegacy(ctx, input),
    legacyReview: () => readReview(deps.meta),
    dismissLegacyReview(input) {
      const changeSeq = deps.db.write((tx) =>
        dropFromReview(tx, deps.meta, input.keys)
          ? deps.feed.append(tx, [{ topic: 'settings', entityId: null, op: 'invalidate' }])
          : deps.feed.head(),
      );
      return { value: { ok: true }, changeSeq };
    },
    setLeadAgentId: (tx, agentId, principal) => setLeadAgentId(ctx, tx, agentId, principal),
    syncLoginItem: () => syncLoginItem(ctx),
    async importLegacyFromHost() {
      try {
        const answer = await deps.host.call('legacy.readUiSettings', {});
        const parsed = parseBridgeResult('core-to-main', 'legacy.readUiSettings', answer);
        if (!parsed.success || parsed.data === null) return;
        await importLegacy(ctx, {
          preferences: persistedState(parsed.data.preferences),
          settings: persistedState(parsed.data.settings),
        });
      } catch (error) {
        deps.logger.warn('legacy settings import from main failed', { error });
      }
    },
  };
  return service;
}
