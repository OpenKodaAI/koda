import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { StatusDot } from '@/design-system/primitives';
import { providerCommands } from '@/services';
import { reportError } from '../lib/actions';
import { BaseUrlField } from './ConnectionSection';
import { PullModelField } from './PullModelField';
import { SectionTitle } from './SectionTitle';
import { TestConnectionButton } from './TestConnectionButton';

export interface LocalConnectionSectionProps {
  provider: Provider;
}

/** Local runtime (Ollama / LM Studio): base URL, detected models and "Pull a model". */
export function LocalConnectionSection({ provider }: LocalConnectionSectionProps) {
  const { t } = useTranslation('providers');
  const current = provider.credentials.find((credential) => credential.isDefault);

  return (
    <section aria-labelledby="provider-connection" className="flex flex-col gap-3">
      <SectionTitle
        id="provider-connection"
        action={
          <span className="flex items-center gap-1.5 text-sm text-fg-muted">
            <StatusDot tone={provider.status === 'error' ? 'danger' : 'success'} size={6} />
            {t('local.detected', { count: provider.models.length })}
          </span>
        }
      >
        {t('connection.title')}
      </SectionTitle>
      <div className="flex flex-col gap-5">
        <BaseUrlField provider={provider} hint={t('local.baseUrlHint')} />
        {provider.brand === 'ollama' ? <PullModelField providerId={provider.id} /> : null}
        {current ? (
          <TestConnectionButton
            resetKey={provider.baseUrl}
            run={() =>
              providerCommands.testConnection({ credentialId: current.id }).catch((caught) => {
                reportError(caught);
                return undefined;
              })
            }
          />
        ) : null}
      </div>
    </section>
  );
}
