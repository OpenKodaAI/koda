import { ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import { brandLabel } from '@/design-system/brands';
import { useQuery } from '@/services';
import { cn } from '@/shared/lib/cn';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import { BrandMark } from '../shared/BrandMark';
import type { BlockContext, BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { ServiceCardContext, type ServiceCard } from './service-card';
import { ServiceItems } from './ServiceItems';

/** Items shown before "Show N more". */
export const SERVICE_ITEMS_SHOWN = 4;

export interface ServiceBlockProps {
  block: BlockOf<'service'>;
  context: BlockContext;
  /** The place of the block in its message, which an action names. */
  index?: number;
}

/** What the card is about in one line: "Found 3 messages". */
function useSummary({ outcome, items, more = 0 }: BlockOf<'service'>): string {
  const { t } = useBlocksT();
  const kind = items[0]?.kind;
  const alike = items.every((item) => item.kind === kind);
  const count =
    alike && kind === 'rows'
      ? items.reduce((sum, { rows }) => sum + (rows?.total ?? rows?.rows.length ?? 0), 0)
      : items.length + more;
  const words = t(`service.items.${alike && kind ? kind : 'mixed'}`, { count });
  return t(`service.outcome.${outcome}`, { items: words });
}

/**
 * The card of a service (L08 §9.4): what a tool of an integration found or did, drawn as the thing
 * it is, with the logo of the service and with what the person can do next.
 */
export function ServiceBlock({ block, context, index }: ServiceBlockProps) {
  const { t } = useBlocksT();
  const [all, setAll] = useState(false);
  const catalogue = useQuery('integrations.list', {});
  const summary = useSummary(block);
  const { integrationId, accountId, items, more = 0, outcome } = block;

  const entry = catalogue.data?.find(({ id }) => id === integrationId);
  const brand = entry?.brand ?? integrationId;
  const service = entry?.name ?? brandLabel(integrationId);
  // Whose it is only matters to a person who connected the service more than once.
  const account =
    entry && entry.accounts.length > 1
      ? entry.accounts.find(({ id }) => id === accountId)?.name
      : undefined;

  const { messageId, compose } = context;
  const card = useMemo<ServiceCard>(
    () => ({ service, messageId, index, compose, deleted: outcome === 'deleted' }),
    [service, messageId, index, compose, outcome],
  );

  const hidden = items.length - SERVICE_ITEMS_SHOWN;
  const folds = hidden > 0;
  const shown = all || !folds ? items : items.slice(0, SERVICE_ITEMS_SHOWN);
  const wide = items.some(({ kind }) => kind === 'rows');

  return (
    <ServiceCardContext value={card}>
      <BlockCard narrow={!wide} role="group" aria-label={`${service} · ${summary}`}>
        <BlockCardHeader
          icon={<BrandMark brand={brand} size={16} color />}
          title={service}
          meta={summary}
          actions={
            account ? (
              <span className="max-w-40 truncate text-xs text-fg-muted">{account}</span>
            ) : undefined
          }
          className="pb-0.5"
        />
        <ServiceItems items={shown} detail={items.length === 1} />
        {folds ? (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll((value) => !value)}
            className="mx-1.5 mb-1.5 flex h-control-md w-[calc(100%-0.75rem)] items-center justify-center gap-1 rounded-lg text-xs font-medium text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
          >
            {all ? t('list.showLess') : t('list.showMore', { count: hidden })}
            <ChevronDown
              strokeWidth={1.75}
              aria-hidden
              className={cn(
                'size-3.5 transition-transform duration-(--duration-base)',
                all && 'rotate-180',
              )}
            />
          </button>
        ) : null}
        {more > 0 && (all || !folds) ? (
          <p className="px-4 pb-3 text-xs text-fg-muted">
            {t('service.atService', { count: more, service })}
          </p>
        ) : null}
      </BlockCard>
    </ServiceCardContext>
  );
}
