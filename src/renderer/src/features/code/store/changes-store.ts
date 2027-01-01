import { create } from 'zustand';
export type DiffMode = 'unified' | 'split';
export type FileView = 'list' | 'tree';

interface ChangesState {
  diffMode: DiffMode;
  wrap: boolean;
  fileView: FileView;
  setDiffMode: (mode: DiffMode) => void;
  toggleWrap: () => void;
  setFileView: (view: FileView) => void;

  /** Last worktree opened per repo, so other tabs keep the switcher in sync. */
  activeWorktree: Record<string, string>;
  setActiveWorktree: (repoId: string, worktreeId: string) => void;

  messages: Record<string, string>;
  setMessage: (worktreeId: string, message: string) => void;
}

export const useChangesStore = create<ChangesState>((set) => ({
  diffMode: 'unified',
  wrap: false,
  fileView: 'list',
  setDiffMode: (diffMode) => set({ diffMode }),
  toggleWrap: () => set((state) => ({ wrap: !state.wrap })),
  setFileView: (fileView) => set({ fileView }),

  activeWorktree: {},
  setActiveWorktree: (repoId, worktreeId) =>
    set((state) =>
      state.activeWorktree[repoId] === worktreeId
        ? state
        : { activeWorktree: { ...state.activeWorktree, [repoId]: worktreeId } },
    ),

  messages: {},
  setMessage: (worktreeId, message) =>
    set((state) => ({ messages: { ...state.messages, [worktreeId]: message } })),
}));
