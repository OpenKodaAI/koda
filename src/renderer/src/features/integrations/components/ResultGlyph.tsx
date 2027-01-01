import { CircleCheck, CircleDashed, CircleX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { IntegrationActivity } from '@/domain';
import { Tooltip } from '@/design-system/primitives';

export interface ResultGlyphProps {
  result: IntegrationActivity['result'];
}

const glyphs = {
  success: { Icon: CircleCheck, className: 'text-success' },
  failure: { Icon: CircleX, className: 'text-danger' },
  pending: { Icon: CircleDashed, className: 'text-warning' },
} as const;

/** Outcome of one tool call. */
export function ResultGlyph({ result }: ResultGlyphProps) {
  const { t } = useTranslation('integrations');
  const { Icon, className } = glyphs[result];
  const label = t(`result.${result}`);
  return (
    <Tooltip content={label}>
      <span role="img" aria-label={label} className="inline-flex">
        <Icon strokeWidth={1.75} className={`size-3.5 ${className}`} />
      </span>
    </Tooltip>
  );
}
