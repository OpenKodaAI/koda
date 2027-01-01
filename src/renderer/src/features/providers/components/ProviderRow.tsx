import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Button, Meter } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { formatPercent } from '@/shared/lib/format';
import { knownWindows } from '@/shared/models';
import { useUsageLabel } from '../lib/use-usage-label';
import { providerAction, statusLine } from '../lib/status';
import { useProviders } from '../store';
import { ProviderGlyph } from './ProviderGlyph';

export interface ProviderRowProps {
  provider: Provider;
}

export const pill =
  'rounded-full border-transparent bg-hover px-3.5 text-fg shadow-none hover:bg-active';

/** Logo tile, name, one status line (plan, key or local address), the tightest limit and one action. */
export function ProviderRow({ provider }: ProviderRowProps) {
  const { t } = useTranslation('providers');
  const usageLabel = useUsageLabel();
  const select = useProviders((state) => state.select);
  const line = statusLine(provider);
  const action = providerAction(provider);
  // The limit that ends first is the one to know about.
  const limit = knownWindows(provider.usage).sort((a, b) => b.used - a.used)[0];
  const open = () => select(provider.id);

  return (
    <div className="group relative -mx-2 flex min-w-0 items-center gap-3.5 rounded-xl px-2 py-2.5 transition-colors duration-(--duration-fast) hover:bg-hover">
      <ProviderGlyph provider={provider} size="lg" />
      <div className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          onClick={open}
          className="truncate text-left text-base font-medium text-fg outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-ring"
        >
          {provider.name}
        </button>
        <span
          className={cn(
            'line-clamp-2 text-sm wrap-anywhere @4xl:line-clamp-1',
            line.tone === 'danger' ? 'text-danger' : 'text-fg-secondary',
          )}
        >
          {t(`line.${line.key}`, line.values)}
        </span>
        {limit ? (
          <span className="mt-1.5 flex max-w-56 items-center gap-2 text-xs text-fg-muted tabular">
            <Meter
              value={limit.used}
              aria-label={usageLabel(limit)}
              valueText={formatPercent(limit.used)}
              className="flex-1"
            />
            {formatPercent(limit.used)}
          </span>
        ) : null}
      </div>
      <span className="relative z-10 flex shrink-0 items-center">
        {action.kind === 'models' ? (
          <span className="pointer-events-none flex items-center gap-1.5 px-2 text-sm text-fg-muted">
            <Check strokeWidth={2} className="size-3.5" aria-hidden />
            {t('list.modelsOn', { count: action.on })}
          </span>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            className={pill}
            onClick={open}
            aria-label={`${t(action.kind === 'fix' ? 'connection.updateKey' : 'row.connect')} · ${provider.name}`}
          >
            {t(action.kind === 'fix' ? 'connection.updateKey' : 'row.connect')}
          </Button>
        )}
      </span>
    </div>
  );
}
