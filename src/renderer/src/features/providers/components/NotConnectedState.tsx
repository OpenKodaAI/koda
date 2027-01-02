import { ExternalLink, KeyRound, PlugZap } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { ModelIcon } from '@/design-system/brands';
import { Button, Input, toast } from '@/design-system/primitives';
import {
  agentCliOf,
  connectLocal,
  connectWithKey,
  useCatalogue,
  useDataLayer,
  type ConnectOutcome,
} from '@/services';
import { errorText, reportError } from '../lib/actions';
import { isLocalBrand, takesKey } from '../lib/catalog';
import { useKeyInput } from '../lib/key-input';
import { KEY_PAGES } from '../lib/key-pages';
import { SubscriptionOffer } from '../runtimes/SubscriptionOffer';
import { ProviderGlyph } from './ProviderGlyph';

export interface NotConnectedStateProps {
  provider: Provider;
}

/**
 * Centred explainer for a provider that isn't connected yet: the plan through the vendor's own
 * program first, then a key field (Secure Form, tested before it is stored) or, for a local
 * server, one Connect button. "Models you'll get" is the brand's catalogue
 * (`providers.catalogue`), since a disconnected row lists none.
 */
export function NotConnectedState({ provider }: NotConnectedStateProps) {
  const { t } = useTranslation('providers');
  const {
    attach,
    onChange: onKeyChange,
    valid: keyValid,
    read: readKey,
    clear: clearKey,
  } = useKeyInput();
  const [verifying, setVerifying] = useState(false);
  const catalogue = useCatalogue(provider.brand);
  const local = isLocalBrand(provider.brand);
  const models = catalogue.data ?? [];
  const keyPage = KEY_PAGES[provider.brand];
  const plan = useDataLayer().target !== 'pwa' && agentCliOf(provider.brand) !== undefined;

  const connect = async () => {
    setVerifying(true);
    try {
      const outcome: ConnectOutcome = local
        ? await connectLocal({
            connectionId: provider.id,
            brand: provider.brand,
            label: t('connection.title'),
          })
        : await connectWithKey({
            connectionId: provider.id,
            brand: provider.brand,
            key: readKey(),
            label: t('connection.apiKey'),
          });
      if (!outcome.ok) {
        toast({ tone: 'danger', title: errorText(outcome.code, outcome.params) });
        return;
      }
      clearKey();
      toast({ tone: 'success', title: t('toast.connected', { name: provider.name }) });
    } catch (caught) {
      reportError(caught);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-md animate-fade-up flex-col items-center gap-5 py-10 text-center">
      <ProviderGlyph provider={provider} size="xl" />
      <div className="flex flex-col gap-1.5">
        <h2 className="text-xl font-medium">{t('notConnected.title', { name: provider.name })}</h2>
        <p className="text-sm text-fg-muted">
          {t(`providerDescriptions.${provider.brand}`, { defaultValue: '' })}
        </p>
      </div>
      {plan ? <SubscriptionOffer brand={provider.brand} /> : null}
      {local ? (
        <Button
          size="lg"
          variant="primary"
          icon={<PlugZap strokeWidth={1.75} />}
          loading={verifying}
          disabled={verifying}
          onClick={() => void connect()}
        >
          {t('common:actions.connect')}
        </Button>
      ) : takesKey(provider.brand) ? (
        <div className="flex w-full flex-col items-center gap-3">
          {plan ? (
            <h3 className="self-start pt-1 text-sm font-medium">{t('subscription.orKey')}</h3>
          ) : null}
          <form
            className="flex w-full items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (keyValid && !verifying) void connect();
            }}
          >
            <Input
              ref={attach}
              type="password"
              autoComplete="off"
              spellCheck={false}
              onChange={onKeyChange}
              placeholder={t('notConnected.placeholder', { name: provider.name })}
              aria-label={t('connection.apiKey')}
              leading={<KeyRound strokeWidth={1.75} className="size-3.5" />}
              containerClassName="flex-1"
              size="lg"
              className="font-mono"
            />
            <Button
              type="submit"
              size="lg"
              variant="primary"
              loading={verifying}
              disabled={!keyValid || verifying}
            >
              {t('common:actions.connect')}
            </Button>
          </form>
          {keyPage ? (
            <a
              href={keyPage}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 text-sm text-fg-muted hover:text-fg"
            >
              {t('notConnected.whereKey')}
              <ExternalLink strokeWidth={1.75} className="size-3" />
            </a>
          ) : null}
        </div>
      ) : null}
      {models.length ? (
        <div className="flex w-full flex-col gap-1 pt-2 text-left">
          <p className="pb-1 text-sm font-medium">{t('notConnected.youGet')}</p>
          {models.map((model) => (
            <div key={model.id} className="flex min-h-10 items-center gap-3">
              <ModelIcon
                model={model.slug}
                provider={provider.brand}
                size={20}
                label={null}
                color
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{model.name}</span>
                {model.description ? (
                  <span className="truncate text-xs text-fg-muted">{model.description}</span>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
