import { create } from 'zustand';
import type { PermissionMode } from '@/domain';
import { localOnlyWriter, type SettingsWriter, type SettingValues } from '@/shared/preferences';
import { settingsFromCore, settingsToCore } from './settings-map';

/** Settings that are not presentation preferences (those live in `usePreferences`). */
export interface SettingsValues {
  launchAtLogin: boolean;
  landingPage: 'last' | 'inbox' | 'chat' | 'tasks' | 'agents';
  confirmClose: boolean;
  /** The computer does not go to sleep by itself while Koda is open. */
  keepAwake: boolean;
  permissionMode: PermissionMode;
  workspaceFolder: string;
  doNotDisturb: boolean;
  dndFrom: string;
  dndTo: string;
  badge: boolean;
  branchPrefix: string;
  autoFetch: 'off' | '5m' | '15m' | '60m';
  worktreePath: string;
  projectsFolder: string;
  autoCleanupWorktrees: 'off' | '1d' | '7d' | '30d';
  terminalScrollback: number;
  draftPrs: boolean;
  mcpApps: boolean;
  coAuthor: boolean;
  automaticBackups: boolean;
  backupRetention: number;
}

/**
 * What the screen shows before `settings.all` arrives: the registry defaults (L26 §5.1). Paths
 * stay empty rather than guessed: the Core resolves them against the real home folder.
 */
export const settingsDefaults: SettingsValues = {
  launchAtLogin: false,
  landingPage: 'last',
  confirmClose: true,
  keepAwake: true,
  permissionMode: 'ask',
  workspaceFolder: '',
  doNotDisturb: false,
  dndFrom: '22:00',
  dndTo: '08:00',
  badge: true,
  branchPrefix: 'koda/',
  autoFetch: '15m',
  worktreePath: '',
  projectsFolder: '',
  autoCleanupWorktrees: 'off',
  terminalScrollback: 10000,
  draftPrs: true,
  mcpApps: false,
  coAuthor: true,
  automaticBackups: true,
  backupRetention: 7,
};

interface SettingsState extends SettingsValues {
  /** False until the first `settings.all` value is projected. */
  loaded: boolean;
  /** The row that changed last, for the "Saved" tick. */
  lastSaved?: { id: string; at: number };
  /** Shows `patch` at once and writes it through `settings.set`; a failure snaps back. */
  update: (rowId: string, patch: Partial<SettingsValues>) => void;
  markSaved: (rowId: string) => void;
  clearSaved: (at: number) => void;
  /** `settings.reset` of every key this store projects. */
  reset: () => void;
}

let writer: SettingsWriter = localOnlyWriter;
/** Distinguishes saves for the tick; not a time (L30: no clock reads in stores). */
let saves = 0;

/**
 * Settings that are not presentation preferences (L30 §5.9 row 21): a projection of
 * `settings.all` written with `settings.set`. Nothing is persisted; the legacy `koda.settings` key
 * is imported once by `settings.importLegacy` and deleted (§5.10).
 */
export const useSettingsStore = create<SettingsState>()((set, get) => ({
  ...settingsDefaults,
  loaded: false,
  update: (rowId, patch) => {
    const before = get();
    const changes = settingsToCore(patch, before);
    set(patch);
    if (Object.keys(changes).length === 0) return get().markSaved(rowId);
    writer.write(changes).then(
      () => get().markSaved(rowId),
      () => {
        const now = get();
        const revert: Partial<SettingsValues> = {};
        for (const field of Object.keys(patch) as (keyof SettingsValues)[]) {
          if (now[field] === patch[field]) Object.assign(revert, { [field]: before[field] });
        }
        set(revert);
      },
    );
  },
  markSaved: (rowId) => set({ lastSaved: { id: rowId, at: ++saves } }),
  clearSaved: (at) => set((s) => (s.lastSaved?.at === at ? { lastSaved: undefined } : s)),
  reset: () => {
    set({ lastSaved: undefined });
    void writer.reset(Object.keys(settingsToCore(settingsDefaults, null))).catch(() => {});
  },
}));

/** Connects the store to `settings.set` / `settings.reset` (the app does it at start-up). */
export function connectSettingsStore(next: SettingsWriter | undefined): void {
  writer = next ?? localOnlyWriter;
}

/** Projects a `settings.all` value into the store. */
export function applySettings(values: SettingValues): void {
  const state = useSettingsStore.getState();
  const next = settingsFromCore(values, state);
  if (Object.keys(next).length > 0 || !state.loaded)
    useSettingsStore.setState({ ...next, loaded: true });
}
