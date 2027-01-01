import { useTranslation } from 'react-i18next';
import type { CoreAutomationRun } from '@/services';
import { StatusGlyph, type AgentStatus } from '@/design-system/primitives';

export interface RunStatusGlyphProps {
  status: CoreAutomationRun['status'];
  size?: number;
  className?: string;
}

const glyph: Record<CoreAutomationRun['status'], AgentStatus> = {
  success: 'done',
  failed: 'failed',
  running: 'working',
  skipped: 'queued',
  queued: 'queued',
  cancelled: 'idle',
};

/** Shape + color of a run's outcome, with a translated label. */
export function RunStatusGlyph({ status, size = 14, className }: RunStatusGlyphProps) {
  const { t } = useTranslation('automations');
  return (
    <StatusGlyph
      status={glyph[status]}
      size={size}
      label={t(`run.${status}`)}
      className={className}
    />
  );
}
