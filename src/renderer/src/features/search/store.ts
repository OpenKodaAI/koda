import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Command } from '@/shared/feature';
import { useLayout } from '@/shared/layout';
import type { Scope } from './lib/scope';

/** A feature command plus the i18n namespace its title lives in. */
export type RegisteredCommand = Command & { namespace: string };

/** Paths remembered; the empty view shows the first few that still resolve. */
export const MAX_RECENTS = 12;

/**
 * `new-tab` opens the picked result in a new workspace tab (the title bar's "+" uses it).
 * `new-chat` is a "who do you want to talk to?" picker: it starts scoped to agents, and picking an
 * agent opens the direct conversation with them instead of their profile.
 */
export type SearchMode = 'navigate' | 'new-tab' | 'new-chat';

interface SearchState {
  mode: SearchMode;
  setMode: (mode: SearchMode) => void;
  /** Scope the palette starts in. */
  initialScope: Scope | null;
  /** Bumped on every `openQuickSearch`, so an already-open palette restarts with the new mode. */
  session: number;
  begin: (mode: SearchMode, scope: Scope | null) => void;
  /** Back to plain navigation (on close), without restarting the palette mid-exit. */
  reset: () => void;
  /** Commands contributed by every feature's manifest. */
  commands: RegisteredCommand[];
  /** Most recent first; paths the user went to. */
  recents: string[];
  registerCommands: (commands: RegisteredCommand[]) => void;
  addRecent: (path: string) => void;
  clearRecents: () => void;
}

/** Adds a path to the front of the recents list, de-duplicated and capped. */
export function pushRecent(recents: string[], path: string, max = MAX_RECENTS): string[] {
  return [path, ...recents.filter((entry) => entry !== path)].slice(0, max);
}

export const useSearchStore = create<SearchState>()(
  persist(
    (set) => ({
      mode: 'navigate',
      setMode: (mode) => set({ mode }),
      initialScope: null,
      session: 0,
      begin: (mode, initialScope) =>
        set((state) => ({ mode, initialScope, session: state.session + 1 })),
      reset: () => set({ mode: 'navigate', initialScope: null }),
      commands: [],
      recents: [],
      registerCommands: (commands) => set({ commands }),
      addRecent: (path) => set((state) => ({ recents: pushRecent(state.recents, path) })),
      clearRecents: () => set({ recents: [] }),
    }),
    { name: 'koda.search', partialize: ({ recents }) => ({ recents }) },
  ),
);

/**
 * Hands the app's feature commands to quick search. Call once at startup with `commands` from
 * `app/registry.ts` (features cannot import from `app/`).
 */
export function registerCommands(commands: RegisteredCommand[]): void {
  useSearchStore.getState().registerCommands(commands);
}

/** Scope each mode starts in unless one is given. */
const modeScope: Record<SearchMode, Scope | null> = {
  navigate: null,
  'new-tab': null,
  'new-chat': 'agents',
};

/**
 * Opens quick search. `new-tab` makes Enter open the result in a new tab; `new-chat` picks an agent
 * to talk to. Calling it while the palette is open restarts it in the new mode.
 */
export function openQuickSearch(mode: SearchMode = 'navigate', scope?: Scope | null): void {
  useSearchStore.getState().begin(mode, scope === undefined ? modeScope[mode] : scope);
  useLayout.getState().setSearchOpen(true);
}

/** The conversation `new-chat` mode opens for an agent result id (`agent:<id>`), if any. */
export function directChatHref(itemId: string): string | undefined {
  return itemId.startsWith('agent:') ? `/chat/dm-${itemId.slice('agent:'.length)}` : undefined;
}
