import type { Check } from '@/domain';
import { useBlocksT } from '../use-blocks-t';
import { CheckGlyph } from './CheckGlyph';
import { summarizeChecks } from './checks';

/** "✓ 9 passed · ✕ 1 failed · ◌ 1 running". */
export function ChecksLine({ checks }: { checks: Pick<Check, 'status'>[] }) {
  const { t } = useBlocksT();
  const summary = summarizeChecks(checks);
  const parts = [
    {
      status: 'success',
      count: summary.passed,
      label: t('checks.passed', { count: summary.passed }),
    },
    {
      status: 'failure',
      count: summary.failed,
      label: t('checks.failed', { count: summary.failed }),
    },
    {
      status: 'running',
      count: summary.running,
      label: t('checks.running', { count: summary.running }),
    },
    {
      status: 'skipped',
      count: summary.other,
      label: t('checks.skipped', { count: summary.other }),
    },
  ] as const;

  if (checks.length === 0) return <span className="text-fg-muted">{t('checks.none')}</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {parts
        .filter((part) => part.count > 0)
        .map((part) => (
          <span key={part.status} className="flex items-center gap-1 tabular">
            <CheckGlyph status={part.status} className="size-3" />
            {part.label}
          </span>
        ))}
    </span>
  );
}
