import { CirclePlay, CalendarClock, GitPullRequest, Hand, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PipelineView as Pipeline } from '@/services/code';

const icons = {
  push: Upload,
  'pull-request': GitPullRequest,
  schedule: CalendarClock,
  manual: Hand,
  other: CirclePlay,
} as const;

export interface TriggerLabelProps {
  trigger: Pipeline['trigger'];
}

/** What started a pipeline, as icon + word. */
export function TriggerLabel({ trigger }: TriggerLabelProps) {
  const { t } = useTranslation('code');
  const Icon = icons[trigger];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-fg-muted">
      <Icon strokeWidth={1.75} className="size-3.5" />
      {t(`pipelines.trigger.${trigger}`)}
    </span>
  );
}
