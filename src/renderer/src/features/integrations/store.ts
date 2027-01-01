import { create } from 'zustand';
import type { ConnectMode } from '@/services/integrations';

interface IntegrationsState {
  drawerId: string | null;
  focusAccountId: string | null;
  connectId: string | null;
  hostFlowId?: string;
  connectMode: ConnectMode;
  mcpDialogOpen: boolean;
  logId: string | null;
  mcpPrefill: string;
  openDrawer: (id: string | null, accountId?: string) => void;
  openConnect: (id: string | null, mode?: ConnectMode, hostFlowId?: string) => void;
  setMcpDialogOpen: (open: boolean, prefill?: string) => void;
  openLog: (id: string | null) => void;
}

export const useIntegrations = create<IntegrationsState>((set) => ({
  drawerId: null,
  focusAccountId: null,
  connectId: null,
  connectMode: { kind: 'new' },
  mcpDialogOpen: false,
  logId: null,
  mcpPrefill: '',
  openDrawer: (drawerId, accountId) =>
    set({ drawerId, focusAccountId: drawerId ? (accountId ?? null) : null }),
  openConnect: (connectId, connectMode = { kind: 'new' }, hostFlowId) =>
    set({ connectId, connectMode, hostFlowId }),
  setMcpDialogOpen: (mcpDialogOpen, mcpPrefill = '') => set({ mcpDialogOpen, mcpPrefill }),
  openLog: (logId) => set({ logId }),
}));
