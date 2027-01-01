import { createContext, useContext, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { DraftState, DraftStore } from './draft-store';

const DraftContext = createContext<DraftStore | null>(null);

export function DraftProvider({ store, children }: { store: DraftStore; children: ReactNode }) {
  return <DraftContext.Provider value={store}>{children}</DraftContext.Provider>;
}

export function useDraftStore(): DraftStore {
  const store = useContext(DraftContext);
  if (!store) throw new Error('useDraft must be used inside <DraftProvider>.');
  return store;
}

/** Reads from the agent editor's draft store. */
export function useDraft<T>(selector: (state: DraftState) => T): T {
  return useStore(useDraftStore(), selector);
}
