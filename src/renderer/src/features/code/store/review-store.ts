import { create } from 'zustand';
export type MergeMethod = 'squash' | 'merge' | 'rebase';
export type ReviewAction = 'comment' | 'approve' | 'request-changes';
export const prKey = (repoId: string, number: number) => `${repoId}#${number}`;
/** A review that was not sent yet. It outlives the tab that shows it (L20 §9.6). */
export interface ReviewDraft {
  body: string;
  action: ReviewAction;
  /** The selected review notes, by id. */
  notes: string[];
  /** On its way to the forge, also while no box shows it. */
  sending: boolean;
}
export const NEW_REVIEW: ReviewDraft = { body: '', action: 'comment', notes: [], sending: false };
interface ReviewState {
  mergeMethod: Record<string, MergeMethod>;
  setMergeMethod: (key: string, method: MergeMethod) => void;
  drafts: Record<string, ReviewDraft>;
  editDraft: (key: string, change: Partial<ReviewDraft>) => void;
  dropDraft: (key: string) => void;
}
export const useReviewStore = create<ReviewState>((set) => ({
  mergeMethod: {},
  setMergeMethod: (key, method) =>
    set((state) => ({ mergeMethod: { ...state.mergeMethod, [key]: method } })),
  drafts: {},
  editDraft: (key, change) =>
    set(({ drafts }) => ({
      drafts: { ...drafts, [key]: { ...(drafts[key] ?? NEW_REVIEW), ...change } },
    })),
  dropDraft: (key) =>
    set(({ drafts: { [key]: _gone, ...drafts } }) => ({
      drafts,
    })),
}));
