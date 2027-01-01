import { CircleAlert, CircleCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { KnowledgeItem } from '@/domain';
import { Progress, Tooltip } from '@/design-system/primitives';
import { formatPercent } from '@/shared/lib/format';

export interface KnowledgeStatusProps {
  item: KnowledgeItem;
  /** Icon-only, for narrow rows. */
  compact?: boolean;
}

/** Indexed ✓ / indexing with progress / failed. */
export function KnowledgeStatus({ item, compact = false }: KnowledgeStatusProps) {
  const { t } = useTranslation('agents');
  if (item.status === 'indexed') {
    const icon = <CircleCheck strokeWidth={1.75} className="size-3.5 text-success" />;
    return compact ? (
      <Tooltip content={t('knowledge.status.indexed')}>
        <span role="img" aria-label={t('knowledge.status.indexed')} className="shrink-0">
          {icon}
        </span>
      </Tooltip>
    ) : (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-fg-muted">
        {icon}
        {t('knowledge.status.indexed')}
      </span>
    );
  }
  if (item.status === 'failed') {
    const icon = <CircleAlert strokeWidth={1.75} className="size-3.5 text-danger" />;
    return compact ? (
      <Tooltip content={t('knowledge.status.failed')}>
        <span role="img" aria-label={t('knowledge.status.failed')} className="shrink-0">
          {icon}
        </span>
      </Tooltip>
    ) : (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-danger">
        {icon}
        {t('knowledge.status.failed')}
      </span>
    );
  }
  const progress = item.progress ?? 0;
  return (
    <span className="inline-flex shrink-0 items-center gap-2 text-xs text-fg-muted tabular">
      <Progress
        value={progress}
        size="sm"
        tone="info"
        className={compact ? 'w-10' : 'w-16'}
        aria-label={t('knowledge.status.indexingNamed', { name: item.name })}
      />
      {formatPercent(progress)}
    </span>
  );
}
