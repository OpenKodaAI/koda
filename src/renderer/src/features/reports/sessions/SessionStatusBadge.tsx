import { useTranslation } from 'react-i18next';
import { Badge, type BadgeTone } from '@/design-system/primitives';
import type { SessionUsageRow } from '@/services';

export interface SessionStatusBadgeProps {
  status: SessionUsageRow['status'];
}

const tone: Record<SessionUsageRow['status'], BadgeTone> = {
  running: 'warning',
  completed: 'success',
  failed: 'danger',
  stopped: 'neutral',
};

export function SessionStatusBadge({ status }: SessionStatusBadgeProps) {
  const { t } = useTranslation('reports');
  return (
    <Badge tone={tone[status]} dot size="sm">
      {t(`sessions.badge.${status}`)}
    </Badge>
  );
}
