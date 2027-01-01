import { CircleCheck, CircleDashed, FileWarning, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PullRequest } from '@/domain';
import { Tooltip } from '@/design-system/primitives';

export interface ReviewerStateProps {
  state: PullRequest['reviewers'][number]['state'];
}

const icons = {
  approved: <CircleCheck strokeWidth={1.75} className="size-4 text-success" />,
  'changes-requested': <FileWarning strokeWidth={1.75} className="size-4 text-danger" />,
  pending: <CircleDashed strokeWidth={1.75} className="size-4 text-warning" />,
  commented: <MessageSquare strokeWidth={1.75} className="size-4 text-fg-muted" />,
} as const;

/** One reviewer's verdict as an icon with a tooltip. */
export function ReviewerState({ state }: ReviewerStateProps) {
  const { t } = useTranslation('code');
  return (
    <Tooltip content={t(`reviewerState.${state}`)}>
      <span role="img" aria-label={t(`reviewerState.${state}`)} className="inline-flex">
        {icons[state]}
      </span>
    </Tooltip>
  );
}
