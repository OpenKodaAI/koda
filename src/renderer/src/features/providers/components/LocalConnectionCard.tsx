import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Card, CardBody, CardHeader, CardTitle, StatusDot } from '@/design-system/primitives';
import { providerCommands } from '@/services';
import { reportError } from '../lib/actions';
import { BaseUrlField } from './ConnectionCard';
import { PullModelField } from './PullModelField';
import { TestConnectionButton } from './TestConnectionButton';

export interface LocalConnectionCardProps {
  provider: Provider;
}

/** Local runtime (Ollama / LM Studio): base URL, detected models and "Pull a model". */
export function LocalConnectionCard({ provider }: LocalConnectionCardProps) {
  const { t } = useTranslation('providers');
  const current = provider.credentials.find((credential) => credential.isDefault);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('connection.title')}</CardTitle>
        <span className="flex items-center gap-1.5 text-xs text-fg-muted">
          <StatusDot tone={provider.status === 'error' ? 'danger' : 'success'} size={6} />
          {t('local.detected', { count: provider.models.length })}
        </span>
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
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
      </CardBody>
    </Card>
  );
}
