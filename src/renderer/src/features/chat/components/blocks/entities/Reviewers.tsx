import { Check, Circle, MessageSquare, X } from 'lucide-react';
import type { PullRequest } from '@/domain';
import { Avatar } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../use-blocks-t';

const stateIcon = {
  approved: { icon: Check, className: 'bg-success-mark text-canvas' },
  'changes-requested': { icon: X, className: 'bg-warning-mark text-canvas' },
  commented: { icon: MessageSquare, className: 'bg-info text-canvas' },
  pending: { icon: Circle, className: 'bg-raised text-fg-muted' },
} as const;

/** Reviewer avatars with a small state badge each. */
export function Reviewers({ reviewers }: { reviewers: PullRequest['reviewers'] }) {
  const { t } = useBlocksT();
  if (reviewers.length === 0) return null;
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label={t('pr.reviewers')}>
      {reviewers.map((reviewer) => {
        const state = stateIcon[reviewer.state];
        return (
          <li key={reviewer.name} className="flex items-center gap-1.5">
            <span className="relative">
              <Avatar name={reviewer.name} size="sm" />
              <span
                className={cn(
                  'absolute -right-1 -bottom-1 flex size-2.5 items-center justify-center rounded-full ring-2 ring-surface',
                  state.className,
                )}
              >
                <state.icon strokeWidth={3} className="size-1.5" aria-hidden />
              </span>
            </span>
            <span className="text-fg-secondary">{reviewer.name}</span>
            <span className={reviewer.state === 'pending' ? 'sr-only' : 'text-fg-muted'}>
              {t(`pr.reviewState.${reviewer.state}`)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
