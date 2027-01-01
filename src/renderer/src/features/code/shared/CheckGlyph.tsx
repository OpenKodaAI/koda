import { useTranslation } from 'react-i18next';
import type { Check } from '@/domain';
import { StatusGlyph, type AgentStatus } from '@/design-system/primitives';

const glyph: Record<Check['status'], AgentStatus> = {
  success: 'done',
  failure: 'failed',
  running: 'working',
  queued: 'queued',
  skipped: 'idle',
  cancelled: 'idle',
};

export interface CheckGlyphProps {
  status: Check['status'];
  size?: number;
  className?: string;
}

/** Status glyph for a check, job or pipeline, with a translated label. */
export function CheckGlyph({ status, size = 14, className }: CheckGlyphProps) {
  const { t } = useTranslation('code');
  return (
    <StatusGlyph
      status={glyph[status]}
      size={size}
      label={t(`checkStatus.${status}`)}
      className={className}
    />
  );
}
