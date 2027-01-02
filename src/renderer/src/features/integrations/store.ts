import { create } from 'zustand';
import type { ConnectMode } from '@/services/integrations';

interface IntegrationsState {
  drawerId: string | null;
  focusAccountId: string | null;
  connectId: string | null;
  hostFlowId?: string;
  /** The person pressed the app itself: its sign-in begins at once if it asks for nothing. */
  direct: boolean;
  connectMode: ConnectMode;
  mcpDialogOpen: boolean;
  logId: string | null;
  mcpPrefill: string;
  openDrawer: (id: string | null, accountId?: string) => void;
  openConnect: (id: string | null, mode?: ConnectMode, hostFlowId?: string) => void;
  signIn: (id: string, mode?: ConnectMode) => void;
  setMcpDialogOpen: (open: boolean, prefill?: string) => void;
  openLog: (id: string | null) => void;
}

export const useIntegrations = create<IntegrationsState>((set) => ({
  drawerId: null,
  focusAccountId: null,
  connectId: null,
  direct: false,
  connectMode: { kind: 'new' },
  mcpDialogOpen: false,
  logId: null,
  mcpPrefill: '',
  openDrawer: (drawerId, accountId) =>
    set({ drawerId, focusAccountId: drawerId ? (accountId ?? null) : null }),
  openConnect: (connectId, connectMode = { kind: 'new' }, hostFlowId) =>
    set({ connectId, connectMode, hostFlowId, direct: false }),
  signIn: (connectId, connectMode = { kind: 'new' }) =>
    set({ connectId, connectMode, hostFlowId: undefined, direct: true }),
  setMcpDialogOpen: (mcpDialogOpen, mcpPrefill = '') => set({ mcpDialogOpen, mcpPrefill }),
  openLog: (logId) => set({ logId }),
}));
