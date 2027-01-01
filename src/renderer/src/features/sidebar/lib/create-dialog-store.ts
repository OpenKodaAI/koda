import { create } from 'zustand';

export type CreateDialogKind = 'channel' | 'session' | 'project';

/** Which create dialog is open, so menus anywhere in the sidebar can open one. */
export const useCreateDialog = create<{
  kind: CreateDialogKind | null;
  open: (kind: CreateDialogKind) => void;
  close: () => void;
}>()((set) => ({
  kind: null,
  open: (kind) => set({ kind }),
  close: () => set({ kind: null }),
}));
