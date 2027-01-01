import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProviderBrand } from '@/domain';
import { Button, Select } from '@/design-system/primitives';
import { runCommand, useDataLayer, useQuery } from '@/services';
import { forBrand, localTarget, signedIn } from './installations';

interface ChoiceProps {
  brand: ProviderBrand;
  disabled: boolean;
  onStart: () => void;
  onResult: (outcome: { status: 'ok'; models: number } | { status: 'error' }) => void;
}
export function useSubscription(brand: ProviderBrand) {
  const local = useDataLayer().target !== 'pwa';
  const listings = useQuery('runtimes.list', {});
  const subscriptions = useQuery('providers.subscriptionOptions', {});
  const providers = useQuery('providers.list', {});
  const provider = providers.data?.find((p) => p.brand === brand && !p.removable && p.enabled);
  const options =
    listings.data
      ?.filter((row) => row.hostId === localTarget && forBrand(row, brand))
      .flatMap(signedIn)
      .filter((login) =>
        provider?.credentials.some(
          (c) => c.id === login.id && c.kind === 'cli' && c.status === 'ok',
        ),
      ) ?? [];
  const verified =
    subscriptions.status === 'ready' &&
    subscriptions.data?.some(
      (s) =>
        s.brand === brand &&
        s.signedIn &&
        s.installed &&
        s.supported &&
        s.flagEnabled &&
        s.disclosureAccepted,
    );
  const ready =
    verified &&
    local &&
    !!provider &&
    options.length > 0 &&
    listings.status === 'ready' &&
    providers.status === 'ready';
  return {
    ready,
    provider,
    options,
    refreshing: listings.refetching || providers.refetching || subscriptions.refetching,
  };
}
export function SubscriptionChoice({ brand, disabled, onStart, onResult }: ChoiceProps) {
  const { t } = useTranslation('providers');
  const { ready, provider, options, refreshing } = useSubscription(brand);
  const [choice, setChoice] = useState<string>();
  const busy = useRef(false);
  const selected = choice
    ? options.find((c) => c.id === choice)
    : options.length === 1
      ? options[0]
      : undefined;
  if (!ready || !provider) {
    return <p className="text-xs text-fg-muted">{t('onboarding:connect.cli_in_labs')}</p>;
  }
  const connect = async () => {
    if (disabled || busy.current || !selected || refreshing) return;
    busy.current = true;
    onStart();
    try {
      const probe = await runCommand('runtimes.probe', { credentialId: selected.id });
      if (!probe.signedIn) {
        onResult({ status: 'error' });
        return;
      }
      await runCommand('providers.setDefaultCredential', {
        connectionId: provider.id,
        credentialId: selected.id,
      });
      onResult({ status: 'ok', models: probe.models });
    } catch {
      onResult({ status: 'error' });
    } finally {
      busy.current = false;
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {(options.length > 1 || !!choice) && (
        <Select
          value={selected?.id}
          onValueChange={setChoice}
          disabled={disabled}
          placeholder={t('runtime.selectAccount')}
          aria-label={t('runtime.selectAccount')}
          options={options.map((c) => ({ value: c.id, label: c.label }))}
        />
      )}
      {options.length === 1 && !choice && (
        <span className="truncate text-xs text-fg-muted">{selected?.label}</span>
      )}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={disabled || !selected || refreshing}
        onClick={() => void connect()}
      >
        {t('runtime.subscription')}
      </Button>
    </div>
  );
}
