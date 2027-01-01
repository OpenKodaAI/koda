import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { useProviders } from '../store';
import { ProviderGlyph } from './ProviderGlyph';

/** A provider that can be added: its logo and its name open its page. */
export function AvailableProvider({ provider }: { provider: Provider }) {
  const { t } = useTranslation('providers');
  const select = useProviders((state) => state.select);
  return (
    <button
      type="button"
      aria-label={`${t('row.connect')} · ${provider.name}`}
      onClick={() => select(provider.id)}
      className="flex h-12 w-full min-w-0 items-center gap-3 rounded-xl px-3 text-left text-base text-fg-secondary transition-[background-color,color,scale] duration-(--duration-press) ease-press hover:bg-hover hover:text-fg active:scale-[0.98]"
    >
      <ProviderGlyph provider={provider} size="sm" />
      <span className="truncate">{provider.name}</span>
    </button>
  );
}
