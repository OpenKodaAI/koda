import { cn } from '@/shared/lib/cn';
import type { DecisionBlockData } from '../types';

/**
 * What the person answers, row by row. Two agents in one question repeat the same labels, so the
 * place names a row. Long words (the instructions of a new agent) keep their lines.
 */
export function DecisionRows({
  rows,
  compact,
}: {
  rows: NonNullable<DecisionBlockData['details']>;
  compact?: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <dl
      className={cn(
        'grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5',
        compact ? 'pt-2.5 text-xs' : 'pt-3 text-sm',
      )}
    >
      {rows.map(({ label, value }, index) => (
        <div key={`${index.toString()}:${label}`} className="contents">
          <dt className="text-fg-muted">{label}</dt>
          <dd className="min-w-0 wrap-anywhere whitespace-pre-line text-fg-secondary">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
