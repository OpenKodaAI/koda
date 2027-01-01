import { create } from 'zustand';
import type { InboxFilter } from './lib/inbox-view';

interface InboxState {
  filter: InboxFilter;
  selectedId?: string | undefined;
  /** Read items are folded away once everything is caught up, until the user asks for them. */
  showRead: boolean;
  setFilter: (filter: InboxFilter) => void;
  select: (id: string | undefined) => void;
  setShowRead: (showRead: boolean) => void;
}

const initial = { filter: 'all' as InboxFilter, selectedId: undefined, showRead: true };

/** What the inbox page shows. Items, read marks, snoozes and answers live in the Core (L25). */
export const useInboxStore = create<InboxState>()((set) => ({
  ...initial,
  setFilter: (filter) => set({ filter, selectedId: undefined, showRead: true }),
  select: (selectedId) => set({ selectedId }),
  setShowRead: (showRead) => set({ showRead }),
}));

/** Test helper: back to the first state. */
export function resetInboxStore(): void {
  useInboxStore.setState(initial);
}
