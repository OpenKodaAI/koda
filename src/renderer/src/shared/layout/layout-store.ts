import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 420;
export const RIGHT_PANEL_MIN = 280;
export const RIGHT_PANEL_MAX = 640;

export type PanelKind = 'context' | 'overview';

interface LayoutState {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  /** The panel of a page that is worked in beside it (a chat, a diff). Open at first. */
  rightPanelOpen: boolean;
  /** The panel of a page that already says it all: totals and shortcuts. Closed at first. */
  overviewPanelOpen: boolean;
  /** Which of the two the page on screen has. */
  panelKind: PanelKind;
  rightPanelWidth: number;
  searchOpen: boolean;
  /** The sidebar over the page of a narrow window. It never opens by itself. */
  sidebarSheet: boolean;
  /** Conversation that was opened from the sheet: its arrow leads back there. */
  sheetLeadsTo: string | null;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  toggleRightPanel: () => void;
  setRightPanelOpen: (open: boolean) => void;
  setPanelKind: (kind: PanelKind) => void;
  setRightPanelWidth: (width: number) => void;
  setSearchOpen: (open: boolean) => void;
  setSidebarSheet: (open: boolean) => void;
  setSheetLeadsTo: (key: string) => void;
}

const openField = (state: Pick<LayoutState, 'panelKind'>) =>
  state.panelKind === 'overview' ? 'overviewPanelOpen' : 'rightPanelOpen';

/** Whether the panel of the page on screen is open. */
export const isPanelOpen = (
  state: Pick<LayoutState, 'panelKind' | 'rightPanelOpen' | 'overviewPanelOpen'>,
): boolean => state[openField(state)];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Window chrome state shared by the shell and every feature. */
export const useLayout = create<LayoutState>()(
  persist(
    (set) => ({
      sidebarCollapsed: false,
      sidebarWidth: 280,
      rightPanelOpen: true,
      overviewPanelOpen: false,
      panelKind: 'context',
      rightPanelWidth: 360,
      searchOpen: false,
      sidebarSheet: false,
      sheetLeadsTo: null,
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setSidebarWidth: (width) => set({ sidebarWidth: clamp(width, SIDEBAR_MIN, SIDEBAR_MAX) }),
      toggleRightPanel: () => set((state) => ({ [openField(state)]: !isPanelOpen(state) })),
      setRightPanelOpen: (open) => set((state) => ({ [openField(state)]: open })),
      setPanelKind: (panelKind) => set({ panelKind }),
      setRightPanelWidth: (width) =>
        set({ rightPanelWidth: clamp(width, RIGHT_PANEL_MIN, RIGHT_PANEL_MAX) }),
      setSearchOpen: (searchOpen) => set({ searchOpen }),
      setSidebarSheet: (sidebarSheet) => set({ sidebarSheet }),
      setSheetLeadsTo: (sheetLeadsTo) => set({ sheetLeadsTo }),
    }),
    {
      name: 'koda.layout',
      partialize: ({
        sidebarCollapsed,
        sidebarWidth,
        rightPanelOpen,
        overviewPanelOpen,
        rightPanelWidth,
      }) => ({
        sidebarCollapsed,
        sidebarWidth,
        rightPanelOpen,
        overviewPanelOpen,
        rightPanelWidth,
      }),
    },
  ),
);
