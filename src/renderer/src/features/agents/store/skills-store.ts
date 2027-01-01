import { create } from 'zustand';
import type { SkillPlacement } from '../lib/skills';

/** What the skill editor shows: a new skill (pre-placed) or an existing one. */
export type SkillEditorTarget =
  { kind: 'new'; placement: SkillPlacement } | { kind: 'edit'; id: string };

interface SkillsState {
  editor: SkillEditorTarget | null;
  /** Changes on every open, so the editor starts fresh even for the same target. */
  editorKey: number;
  openNew: (placement?: SkillPlacement) => void;
  openSkill: (id: string) => void;
  closeEditor: () => void;
}

export const useSkillsStore = create<SkillsState>((set) => ({
  editor: null,
  editorKey: 0,
  openNew: (placement = { scope: 'global' }) =>
    set((state) => ({ editor: { kind: 'new', placement }, editorKey: state.editorKey + 1 })),
  openSkill: (id) =>
    set((state) => ({ editor: { kind: 'edit', id }, editorKey: state.editorKey + 1 })),
  closeEditor: () => set({ editor: null }),
}));
