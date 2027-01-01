import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Button, toast } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { syncModels } from '../lib/actions';
import { enabledCount } from '../lib/models';
import { ModelRow } from './ModelRow';

export interface ModelsSectionProps {
  provider: Provider;
}

/** The provider's models as quiet rows with on/off switches. */
export function ModelsSection({ provider }: ModelsSectionProps) {
  const { t } = useTranslation('providers');
  const [refreshing, setRefreshing] = useState(false);
  const usable = provider.status === 'connected';

  const refresh = async () => {
    setRefreshing(true);
    const done = await syncModels(provider.id);
    setRefreshing(false);
    if (done !== undefined) toast({ title: t('toast.modelsUpToDate', { name: provider.name }) });
  };

  return (
    <section aria-labelledby="provider-models" className="@container flex flex-col gap-2">
      <header className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-2 text-sm">
          <h3 id="provider-models" className="text-fg-muted">
            {t('models.title')}
          </h3>
          <p className="truncate text-fg-faint">
            {usable
              ? t('models.enabledOf', {
                  enabled: enabledCount(provider),
                  total: provider.models.length,
                })
              : t('models.unusable', { name: provider.name })}
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={!usable || refreshing}
          onClick={() => void refresh()}
          icon={<RefreshCw strokeWidth={1.75} className={cn(refreshing && 'animate-spin')} />}
        >
          {t('models.refresh')}
        </Button>
      </header>
      {provider.models.length ? (
        <ul className="flex flex-col">
          {provider.models.map((model) => (
            <ModelRow key={model.id} model={model} provider={provider} />
          ))}
        </ul>
      ) : (
        <p className="py-4 text-sm text-fg-muted">{t('models.empty')}</p>
      )}
    </section>
  );
}
