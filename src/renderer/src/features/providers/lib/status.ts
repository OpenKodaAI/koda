import type { Model, Provider } from '@/domain';
import { enabledCount } from './models';

/** The one status line under a provider's name: i18n key under `line.` plus its values. */
export interface StatusLine {
  key: 'plan' | 'subscription' | 'apiKey' | 'local' | 'error' | 'notConnected';
  values: Record<string, string | number>;
  tone?: 'danger';
}

/** "localhost:11434" from "http://localhost:11434/". */
export function shortUrl(url: string | undefined): string {
  return (url ?? '').replace(/^https?:\/\//, '').replace(/\/$/, '');
}

export function statusLine(provider: Provider): StatusLine {
  if (provider.status === 'error') return { key: 'error', values: {}, tone: 'danger' };
  if (provider.status === 'disconnected') return { key: 'notConnected', values: {} };
  if (provider.auth === 'local')
    return { key: 'local', values: { url: shortUrl(provider.baseUrl) || 'localhost' } };
  if (provider.auth === 'subscription')
    return provider.plan
      ? { key: 'plan', values: { plan: provider.plan.name } }
      : { key: 'subscription', values: {} };
  return { key: 'apiKey', values: { key: provider.maskedKey ?? '' } };
}

/** The single action a provider row shows. */
export type ProviderAction = { kind: 'connect' } | { kind: 'fix' } | { kind: 'models'; on: number };

export function providerAction(provider: Provider): ProviderAction {
  if (provider.status === 'disconnected') return { kind: 'connect' };
  if (provider.status === 'error') return { kind: 'fix' };
  return { kind: 'models', on: enabledCount(provider) };
}

/** Why a model can't be picked right now, or `null` when it can. */
export type Unavailable = 'off' | 'notConnected' | 'error';

export function unavailableReason(
  model: Pick<Model, 'enabled'>,
  provider: Pick<Provider, 'status'> | undefined,
): Unavailable | null {
  if (!provider || provider.status === 'disconnected') return 'notConnected';
  if (provider.status === 'error') return 'error';
  return model.enabled ? null : 'off';
}
