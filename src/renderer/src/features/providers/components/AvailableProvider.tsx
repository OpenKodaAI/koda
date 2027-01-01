import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Button } from '@/design-system/primitives';
import { useProviders } from '../store';
import { ProviderGlyph } from './ProviderGlyph';
import { pill } from './ProviderRow';

/** A provider that can be added: its logo, its name and the one action. */
export function AvailableProvider({ provider }: { provider: Provider }) {
  const { t } = useTranslation('providers');
  const select = useProviders((state) => state.select);
  return (
    <div className="-mx-2 flex min-w-0 items-center gap-2.5 rounded-xl px-2 py-1.5 transition-colors duration-(--duration-fast) hover:bg-hover">
      <ProviderGlyph provider={provider} size="md" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{provider.name}</span>
      <Button
        size="sm"
        variant="secondary"
        className={pill}
        onClick={() => select(provider.id)}
        aria-label={`${t('row.connect')} · ${provider.name}`}
      >
        {t('row.connect')}
      </Button>
    </div>
  );
}
