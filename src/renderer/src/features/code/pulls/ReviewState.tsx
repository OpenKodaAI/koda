import { CircleCheck, CircleDashed, FileWarning } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PullRequest } from '@/domain';
import { Tooltip } from '@/design-system/primitives';

export interface ReviewStateProps {
  decision: PullRequest['reviewDecision'];
}

/** Approved / changes requested / review required as one small icon. */
export function ReviewState({ decision }: ReviewStateProps) {
  const { t } = useTranslation('code');
  const label = t(`reviewDecision.${decision}`);
  const icon =
    decision === 'approved' ? (
      <CircleCheck strokeWidth={1.75} className="size-3.5 text-success" />
    ) : decision === 'changes-requested' ? (
      <FileWarning strokeWidth={1.75} className="size-3.5 text-danger" />
    ) : (
      <CircleDashed strokeWidth={1.75} className="size-3.5 text-fg-muted" />
    );
  return (
    <Tooltip content={label}>
      <span role="img" aria-label={label} className="inline-flex">
        {icon}
      </span>
    </Tooltip>
  );
}
