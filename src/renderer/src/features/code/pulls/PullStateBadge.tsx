import { useTranslation } from 'react-i18next';
import type { PullRequest } from '@/domain';
import { Badge, type BadgeTone } from '@/design-system/primitives';
import { PullStateIcon } from './PullStateIcon';

const tones: Record<PullRequest['state'], BadgeTone> = {
  open: 'success',
  draft: 'neutral',
  merged: 'ai',
  closed: 'danger',
};

export interface PullStateBadgeProps {
  state: PullRequest['state'];
}

/** Open (green) · Draft (grey) · Merged (violet) · Closed (red). */
export function PullStateBadge({ state }: PullStateBadgeProps) {
  const { t } = useTranslation('code');
  return (
    <Badge tone={tones[state]} variant="soft" className="h-6 gap-1.5 px-2 text-sm [&_svg]:size-3.5">
      <PullStateIcon state={state} className="mt-0 text-current" />
      {t(`pullState.${state}`)}
    </Badge>
  );
}
