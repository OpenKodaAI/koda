import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import type { Usage } from '@/services';

export interface UsageNotesProps {
  usage: Pick<Usage, 'unpricedRequests' | 'estimatedRequests' | 'cliTurns'>;
  className?: string;
}

/**
 * What the numbers beside it leave out or count another way (L21 §9), in one quiet line. How a
 * CLI turn is counted is one step away.
 */
export function UsageNotes({ usage, className }: UsageNotesProps) {
  const { t } = useTranslation('reports');
  const notes = (
    [
      ['unpriced', usage.unpricedRequests],
      ['estimated', usage.estimatedRequests],
      ['cliTurns', usage.cliTurns],
    ] as const
  ).filter(([, count]) => count > 0);
  if (notes.length === 0) return null;
  return (
    <p
      className={cn(
        'flex flex-wrap items-center gap-x-1.5 text-xs text-fg-muted tabular',
        className,
      )}
    >
      {notes.map(([key, count], index) => (
        <Fragment key={key}>
          {index > 0 ? <span aria-hidden>·</span> : null}
          <span>{t(`notes.${key}`, { count })}</span>
        </Fragment>
      ))}
      <InfoTip>{notes.map(([key]) => t(`notes.explain.${key}`)).join(' ')}</InfoTip>
    </p>
  );
}
