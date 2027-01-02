import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProviderBrand } from '@/domain';
import { brandLabel } from '@/design-system/brands';
import {
  connectAddress,
  connectKey,
  connectServer,
  useAccountDetail,
  useComputerAccounts,
  useLocalServers,
  type LocalServer,
  type TestOutcome,
} from '@/features/providers';
import { useQuery } from '@/services';
import type { OnboardingAction, OnboardingState, ProviderChoice } from './onboarding-reducer';

/** Something to think with: one that works already, or one found here that a press puts to work. */
export interface Source {
  id: string;
  brand: ProviderBrand;
  name: string;
  detail: string;
  state: 'found' | 'busy' | 'connected';
  /** What a press does first, when the program of a plan is not here or is too old. */
  install?: string;
  use?: () => void;
}

/**
 * Everything step 2 knows (L26 §5.9): the connected providers, the accounts and model servers of
 * this computer, and how each of them, a key or an address is put to work.
 */
export function useSources(state: OnboardingState, dispatch: (action: OnboardingAction) => void) {
  const { t } = useTranslation('onboarding');
  const providers = useQuery('providers.list', {});
  const { servers, look } = useLocalServers();
  const [using, setUsing] = useState<LocalServer>();
  const accountDetail = useAccountDetail();
  const accounts = useComputerAccounts(({ brand, models }) => {
    dispatch({ type: 'testStart', provider: brand });
    dispatch({ type: 'testDone', provider: brand, outcome: { status: 'ok', models } });
  });

  const report = async (provider: ProviderChoice, work: Promise<TestOutcome>) => {
    dispatch({ type: 'testStart', provider });
    const outcome = await work;
    dispatch({ type: 'testDone', outcome, provider });
    return outcome.status === 'ok';
  };
  /** The key is passed through, never stored. */
  const tryKey = (provider: ProviderChoice, key: string) => {
    const label = t('providers:connection.apiKey');
    return report(
      provider,
      provider === 'other'
        ? connectAddress({ baseUrl: state.baseUrl, key, label, name: t('connect.server') })
        : connectKey({ brand: provider, key, label }),
    );
  };
  const tryServer = async (server: LocalServer) => {
    setUsing(server);
    await report(
      server.brand,
      connectServer({ server, label: t('providers:connection.title'), name: t('connect.server') }),
    );
    setUsing(undefined);
  };
  const lookForOllama = () =>
    void look().then((now) => {
      if (now.some(({ brand }) => brand === 'ollama')) return;
      dispatch({ type: 'testStart', provider: 'ollama' });
      dispatch({ type: 'testDone', provider: 'ollama', outcome: { status: 'not_running' } });
    });

  const connected = (providers.data ?? []).filter((row) => row.status === 'connected');
  const has = (brand: ProviderBrand) => connected.some((row) => row.brand === brand);
  const local = (servers ?? []).filter((server) =>
    server.brand === 'ollama' ? !has('ollama') : !has('custom'),
  );
  const sources: Source[] = [
    ...connected.map((row) => ({
      id: row.id,
      brand: row.brand,
      name: row.name,
      detail:
        state.models && state.provider === row.brand
          ? t('connect.connected_models', { count: state.models })
          : t('connect.connected'),
      state: 'connected' as const,
    })),
    ...accounts.accounts
      // A program that is not here waits until the person says whose plan they have.
      .filter(
        ({ brand, state: at }) => !has(brand) && (at !== 'missing' || brand === state.provider),
      )
      .map((account) => {
        const { kind, brand, name, state: at } = account;
        const ready = at === 'found' || at === 'signed-in';
        return {
          id: kind,
          brand,
          name,
          detail: ready ? t('connect.account') : accountDetail(account),
          state: accounts.pending === kind ? ('busy' as const) : ('found' as const),
          ...(ready ? {} : { install: t(`providers:subscription.action.${at}`) }),
          use: () => accounts.use(kind),
        };
      }),
    ...local.map((server) => ({
      id: server.baseUrl,
      brand: server.brand,
      name: server.brand === 'ollama' ? brandLabel('ollama') : t('connect.server'),
      detail: t('connect.models_here', { count: server.models }),
      state: using === server ? ('busy' as const) : ('found' as const),
      use: () => void tryServer(server),
    })),
  ];
  return {
    sources,
    connected: connected.length > 0 || state.keyStatus === 'ok',
    issue: accounts.issue,
    dialogs: accounts.dialogs,
    tryKey,
    lookForOllama:
      has('ollama') || local.some(({ brand }) => brand === 'ollama') ? undefined : lookForOllama,
  };
}
