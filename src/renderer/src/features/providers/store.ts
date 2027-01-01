import { create } from 'zustand';
import type { ID, Model, ModelDefaults, Provider, Role } from '@/domain';
import { allModels } from '@/services';

export type ProvidersTab = 'providers' | 'models' | 'defaults';
export type DefaultRole = Role;

/**
 * The Providers page's UI state only (L30 §5.9 row 18). Providers, models and defaults come from
 * the Core through the query cache (`lib/data.ts`); changes go through `lib/actions.ts`. No key is
 * ever kept here: a typed key goes straight to the Secure Form (L03 §5.4).
 */
interface ProvidersUiState {
  tab: ProvidersTab;
  /** Provider whose detail is open in the Providers tab; `null` shows the list. */
  selectedId: ID | null;
  addOpen: boolean;
  /** Model shown in the Models tab drawer. */
  drawerModelId: ID | null;
  /** Selected tab only. Provider defaults come from the Core. */
  authView: Record<ID, Provider['auth']>;

  setTab: (tab: ProvidersTab) => void;
  /** Opens a provider's detail; `null` goes back to the list. */
  select: (id: ID | null) => void;
  setAddOpen: (open: boolean) => void;
  openModel: (id: ID | null) => void;
  setAuthView: (providerId: ID, auth: Provider['auth']) => void;
}

export { allModels };

/**
 * The initial suggestion for an unset fallback: a flagship from a different provider than the chat
 * default, so a limit there doesn't stop work. Never saved on its own (L04 §5.8: the Core owns the
 * fallback); the Defaults tab shows it until the user picks one.
 */
export function pickFallback(providers: readonly Provider[], defaults: ModelDefaults): ID | null {
  const chatProvider = allModels(providers).find((model) => model.id === defaults.chat)?.providerId;
  const candidate = providers
    .filter(
      (provider) =>
        provider.enabled && provider.status === 'connected' && provider.id !== chatProvider,
    )
    .flatMap((provider) => provider.models)
    .find((model: Model) => model.enabled && model.available && model.tier === 'flagship');
  return candidate?.id ?? defaults.chat;
}

export const useProviders = create<ProvidersUiState>((set) => ({
  tab: 'providers',
  selectedId: null,
  addOpen: false,
  drawerModelId: null,
  authView: {},

  setTab: (tab) => set({ tab }),
  select: (selectedId) => set({ selectedId }),
  setAddOpen: (addOpen) => set({ addOpen }),
  openModel: (drawerModelId) => set({ drawerModelId }),
  setAuthView: (providerId, auth) =>
    set((state) => ({ authView: { ...state.authView, [providerId]: auth } })),
}));
