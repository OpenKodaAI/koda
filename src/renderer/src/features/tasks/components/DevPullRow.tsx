import { CircleCheck, CircleDashed, CircleX, GitPullRequest } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { TaskDevelopment } from '@/domain';
import { BrandIcon } from '@/design-system/brands';
import { cn } from '@/shared/lib/cn';
import { stageTone } from '../lib/development';
import { PullGlyph } from './PullGlyph';

export interface DevPullRowProps {
  pull: NonNullable<TaskDevelopment['pull']>;
  /** Where the repository lives; a plain glyph while that is not known. */
  host?: string;
}

const checkIcons = {
  passing: { Icon: CircleCheck, tone: 'text-success' },
  failing: { Icon: CircleX, tone: 'text-danger' },
  running: { Icon: CircleDashed, tone: 'text-warning' },
} as const;

/** Pull request: the forge's mark, `#n title`, then stage · checks · diff size. Opens the PR. */
export function DevPullRow({ pull, host }: DevPullRowProps) {
  const { t } = useTranslation('tasks');
  const checks = pull.checks === 'none' ? null : checkIcons[pull.checks];
  return (
    <Link
      to={pull.href}
      className="flex min-h-10 items-center gap-2.5 rounded-md px-2 py-1.5 outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="flex size-6 shrink-0 items-center justify-center">
        {host ? (
          <BrandIcon brand={host} size={16} label={null} className="text-fg-secondary" />
        ) : (
          <GitPullRequest strokeWidth={1.75} className="size-4 text-fg-muted" aria-hidden />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm text-fg">
          <span className="text-fg-muted tabular">#{pull.number}</span> {pull.title}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
          <PullGlyph pull={{ stage: pull.stage, checks: 'none' }} />
          <span
            className={cn(
              'shrink-0',
              stageTone[pull.stage] === 'text-fg-muted' ? undefined : 'text-fg-secondary',
            )}
          >
            {t(`pull.stage.${pull.stage}`)}
          </span>
          {checks ? (
            <>
              <span aria-hidden>·</span>
              <checks.Icon
                strokeWidth={1.75}
                className={cn('size-3.5 shrink-0', checks.tone)}
                aria-hidden
              />
              <span className="truncate">{t(`pull.checks.${pull.checks}`)}</span>
            </>
          ) : null}
          {pull.additions === null || pull.deletions === null ? null : (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0 tabular">
                <span className="sr-only">
                  {t('dev.diff', { additions: pull.additions, deletions: pull.deletions })}
                </span>
                <span aria-hidden>
                  +{pull.additions} −{pull.deletions}
                </span>
              </span>
            </>
          )}
        </span>
      </div>
    </Link>
  );
}
