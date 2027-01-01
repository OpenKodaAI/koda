import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Meter } from '@/design-system/primitives';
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

/** Logo, name, one line (plan, key or address), then the limit that ends first or what is wrong. */
export function ProviderRow({ provider }: ProviderRowProps) {
  const { t } = useTranslation('providers');
  const usageLabel = useUsageLabel();
  const select = useProviders((state) => state.select);
  const line = statusLine(provider);
  const action = providerAction(provider);
  const limit = knownWindows(provider.usage).sort((a, b) => b.used - a.used)[0];

  return (
    <button
      type="button"
      onClick={() => select(provider.id)}
      className="group/row flex w-full min-w-0 items-center gap-4 rounded-xl px-3 py-2.5 text-left transition-colors duration-(--duration-fast) hover:bg-hover"
    >
      <ProviderGlyph provider={provider} size="md" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-base font-medium text-fg">{provider.name}</span>
        <span
          className={cn(
            'truncate text-sm',
            line.tone === 'danger' ? 'text-danger' : 'text-fg-muted',
          )}
        >
          {t(`line.${line.key}`, line.values)}
        </span>
      </span>
      {limit ? (
        <span className="hidden w-32 items-center gap-2.5 text-sm text-fg-muted tabular @md:flex">
          <Meter
            value={limit.used}
            aria-label={usageLabel(limit)}
            valueText={formatPercent(limit.used)}
            className="flex-1"
          />
          {formatPercent(limit.used)}
        </span>
      ) : null}
      {action.kind === 'fix' ? (
        <span className="rounded-full bg-control px-3 py-1 text-sm font-medium text-fg">
          {t('connection.updateKey')}
        </span>
      ) : action.kind === 'models' ? (
        <span className="hidden w-28 text-right text-sm text-fg-muted tabular @lg:block">
          {t('list.modelsOn', { count: action.on })}
        </span>
      ) : null}
      <ChevronRight
        aria-hidden
        strokeWidth={1.75}
        className="size-4 shrink-0 text-fg-faint transition-colors duration-(--duration-fast) group-hover/row:text-fg-muted"
      />
    </button>
  );
}
