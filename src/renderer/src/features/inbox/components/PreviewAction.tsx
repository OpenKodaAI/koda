import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import type { InboxEntry } from '../lib/inbox-view';
import { DecisionBox } from './DecisionBox';
import { FailureOutput } from './FailureOutput';
import { ItemActions } from './ItemActions';

export interface PreviewActionProps {
  item: InboxEntry;
  onOpen: () => void;
}

const LABEL: Partial<Record<InboxEntry['kind'], string>> = {
  review: 'preview.review',
  notice: 'preview.details',
  decision: 'preview.details',
};

/** What the item holds and what can be done about it. */
export function PreviewAction({ item, onOpen }: PreviewActionProps) {
  const { t } = useTranslation('inbox');
  const { decision, detail, kind } = item;
  const quote = kind === 'mention';
  return (
    <div className="flex flex-col gap-4">
      {decision ? (
        <DecisionBox item={{ ...item, decision }} />
      ) : !detail ? null : kind === 'failed' ? (
        <FailureOutput text={detail} />
      ) : (
        <div
          className={cn(
            quote
              ? 'border-l-2 border-info-line pl-4 text-base text-fg'
              : 'rounded-lg border border-line bg-surface p-4',
          )}
        >
          {quote ? null : (
            <p className="mb-1.5 text-xs font-medium text-fg-muted">
              {t(LABEL[kind] ?? 'preview.summary')}
            </p>
          )}
          <p
            className={cn(
              'break-words whitespace-pre-wrap',
              quote ? 'leading-relaxed' : 'text-sm leading-6 text-fg-secondary',
            )}
          >
            {detail}
          </p>
        </div>
      )}
      <ItemActions item={item} onOpen={onOpen} />
    </div>
  );
}
