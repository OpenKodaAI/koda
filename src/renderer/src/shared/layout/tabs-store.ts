import type { ReactNode } from 'react';
import { create } from 'zustand';

export interface WorkspaceTab {
  id: string;
  /** Router path this tab shows. */
  path: string;
  title: string;
  icon?: ReactNode;
  /** Activity indicator shown on the tab. */
  state?: 'working' | 'needs-you' | 'done' | 'failed';
}

interface TabsState {
  tabs: WorkspaceTab[];
  activeId: string;
  /** Points the active tab at a new path (plain navigation). */
  syncActive: (path: string) => void;
  /** Sets title/icon/state for the tab showing `path`. */
  describe: (path: string, meta: Pick<WorkspaceTab, 'title' | 'icon' | 'state'>) => void;
  open: (path: string) => string;
  close: (id: string) => string | undefined;
  activate: (id: string) => void;
  move: (id: string, toIndex: number) => void;
}

let nextId = 1;
const newId = () => `tab-${nextId++}`;

/** Tabs along the title bar. Each tab remembers one route. */
export const useTabs = create<TabsState>()((set, get) => ({
  tabs: [{ id: 'tab-0', path: '/', title: '' }],
  activeId: 'tab-0',
  syncActive: (path) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === state.activeId && tab.path !== path ? { id: tab.id, path, title: '' } : tab,
      ),
    })),
  describe: (path, meta) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.path === path ? { ...tab, ...meta } : tab)),
    })),
  open: (path) => {
    const existing = get().tabs.find((tab) => tab.path === path);
    if (existing) {
      set({ activeId: existing.id });
      return existing.id;
    }
    const id = newId();
    set((state) => ({ tabs: [...state.tabs, { id, path, title: '' }], activeId: id }));
    return id;
  },
  close: (id) => {
    const { tabs, activeId } = get();
    if (tabs.length === 1) return undefined;
    const index = tabs.findIndex((tab) => tab.id === id);
    const remaining = tabs.filter((tab) => tab.id !== id);
    const nextActive =
      activeId === id ? (remaining[Math.max(0, index - 1)]?.id ?? remaining[0]!.id) : activeId;
    set({ tabs: remaining, activeId: nextActive });
    return remaining.find((tab) => tab.id === nextActive)?.path;
  },
  activate: (activeId) => set({ activeId }),
  move: (id, toIndex) =>
    set((state) => {
      const from = state.tabs.findIndex((tab) => tab.id === id);
      if (from < 0) return state;
      const tabs = [...state.tabs];
      const [tab] = tabs.splice(from, 1);
      tabs.splice(toIndex, 0, tab!);
      return { tabs };
    }),
}));
