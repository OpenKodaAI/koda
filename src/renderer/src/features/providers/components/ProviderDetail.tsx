import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Fold, PageBody } from '@/design-system/primitives';
import { agentCliOf, useDataLayer } from '@/services';
import { cliOnly } from './SubscriptionAccount';
import { ConcurrencyFields } from './ConcurrencyFields';
import { BaseUrlField, ConnectionSection } from './ConnectionSection';
import { LocalConnectionSection } from './LocalConnectionSection';
import { ModelsSection } from './ModelsSection';
import { NotConnectedState } from './NotConnectedState';
import { ProviderHeader } from './ProviderHeader';
import { UsageSection } from './UsageSection';

export interface ProviderDetailProps {
  provider: Provider;
}

/** One provider: connection, usage limits and its models, with a designed state per status. */
export function ProviderDetail({ provider }: ProviderDetailProps) {
  const { t } = useTranslation('providers');
  const here = useDataLayer().target !== 'pwa';
  // The address of a vendor is known, so few people change it; the one of a server is the connection.
  const knownAddress = provider.auth === 'api-key' && provider.brand !== 'custom';

  // A key whose last test was of another address (a base-URL move makes it `untested`, L04 §4.1)
  // keeps the connection card, so it can be tested again; only a row with nothing to test shows
  // the connect explainer.
  const awaitingTest = provider.credentials.some(
    (credential) => credential.isDefault && credential.status === 'untested',
  );
  // A program that only its computer can start has no explainer on the phone.
  const explained = !cliOnly(provider) || (agentCliOf(provider.brand) && here);
  if (
    provider.status === 'disconnected' &&
    !awaitingTest &&
    explained &&
    !provider.credentials.some((c) => c.kind === 'cli')
  ) {
    return (
      <PageBody maxWidth="md" className="flex flex-col px-8">
        <NotConnectedState key={provider.id} provider={provider} />
      </PageBody>
    );
  }

  return (
    <PageBody maxWidth="md" className="flex flex-col gap-10 px-8 pt-6 pb-16">
      <ProviderHeader provider={provider} />
      {provider.auth === 'local' ? (
        <LocalConnectionSection key={provider.id} provider={provider} />
      ) : (
        <ConnectionSection key={provider.id} provider={provider} />
      )}
      <UsageSection provider={provider} />
      <ModelsSection key={`models-${provider.id}`} provider={provider} />
      <Fold
        key={`more-${provider.id}`}
        level={3}
        title={t(knownAddress ? 'detail.addressAndLimits' : 'concurrency.title')}
      >
        {knownAddress ? <BaseUrlField provider={provider} /> : null}
        <ConcurrencyFields provider={provider} />
      </Fold>
    </PageBody>
  );
}
