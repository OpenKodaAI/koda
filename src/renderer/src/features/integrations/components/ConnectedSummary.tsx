import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Integration } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { BrandTile } from './BrandTile';

export interface ConnectedSummaryProps {
  integrations: Integration[];
  onOpen: () => void;
  /** The connected list is showing; the summary acts as its selected filter. */
  selected?: boolean;
}

/** "N connected" with a small stack of their tiles; opens the connected list. */
export function ConnectedSummary({
  integrations,
  onOpen,
  selected = false,
}: ConnectedSummaryProps) {
  const { t } = useTranslation('integrations');
  if (integrations.length === 0) return null;

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-pressed={selected}
      className={cn(
        'flex h-control-lg items-center gap-2.5 rounded-full py-1 pr-2 pl-1 text-sm text-fg-secondary transition-colors duration-(--duration-fast) outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring',
        selected && 'bg-selected text-fg',
      )}
    >
      <span className="flex" aria-hidden>
        {integrations.slice(0, 4).map((integration) => (
          <BrandTile key={integration.id} brand={integration.brand} size="sm" />
        ))}
      </span>
      <span className="tabular">{t('summary.connected', { count: integrations.length })}</span>
      <ChevronRight strokeWidth={1.75} className="size-4 text-fg-muted" aria-hidden />
    </button>
  );
}
