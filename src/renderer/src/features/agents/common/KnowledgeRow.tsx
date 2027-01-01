import { RotateCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { KnowledgeItem } from '@/domain';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { Button, IconButton } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { KnowledgeKindIcon } from './KnowledgeKindIcon';
import { ReadingSummary } from './ReadingSummary';
import { KnowledgeStatus } from './KnowledgeStatus';
import type { ReactNode } from 'react';

export interface KnowledgeRowProps {
  item: KnowledgeItem;
  onRemove: () => void;
  /** Shown for failed items; omit to hide the retry button. */
  onRetry?: () => void;
  children?: ReactNode;
  staged?: boolean;
}

/** One file, link or connected source: icon, name, where it comes from, size and status. */
export function KnowledgeRow({ item, onRemove, onRetry, children, staged }: KnowledgeRowProps) {
  const { t } = useTranslation('agents');

  const { source } = item;

  return (
    <li className="flex min-h-12 items-center gap-3 px-3 py-2">
      {source ? (
        <BrandIcon brand={source.brand} size={16} color label={null} />
      ) : (
        <KnowledgeKindIcon kind={item.kind} />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{item.name}</span>
        {source ? (
          <span className="truncate text-2xs text-fg-muted">
            {[
              brandLabel(source.brand),
              t('knowledge.connect.items', { count: source.itemCount }),
              t('knowledge.connect.syncsDaily'),
            ].join(' · ')}
          </span>
        ) : (
          <span className="truncate font-mono text-2xs text-fg-muted" title={item.location}>
            {item.location}
          </span>
        )}
        {staged && <ReadingSummary item={item} />}
      </div>
      <span className="hidden w-16 shrink-0 text-right text-xs text-fg-muted tabular sm:block">
        {item.sizeBytes ? formatBytes(item.sizeBytes) : '—'}
      </span>
      <div className="flex min-w-28 shrink-0 justify-end">
        {staged ? (
          <span className="text-xs text-fg-secondary">{t('indexing.staged')}</span>
        ) : item.status === 'failed' && onRetry ? (
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            icon={<RotateCw strokeWidth={1.75} />}
            onClick={onRetry}
          >
            {t('common:actions.retry')}
          </Button>
        ) : (
          <KnowledgeStatus item={item} />
        )}
      </div>
      {children}
      <IconButton
        size="sm"
        label={t('knowledge.removeNamed', { name: item.name })}
        onClick={onRemove}
      >
        <X strokeWidth={1.75} />
      </IconButton>
    </li>
  );
}
