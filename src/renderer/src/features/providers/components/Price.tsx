import { useTranslation } from 'react-i18next';
import type { Model } from '@/domain';
import { formatPrice } from '../lib/models';

export interface PriceProps {
  model: Pick<Model, 'inputPricePerMTok' | 'outputPricePerMTok'>;
  className?: string;
}

/** "$3 / $15" per million tokens, or "Free" for local models. */
export function Price({ model, className }: PriceProps) {
  const { t, i18n } = useTranslation('providers');
  if (model.inputPricePerMTok === null || model.outputPricePerMTok === null)
    return <span className={className ?? 'text-fg-muted'}>{t('price_unknown')}</span>;
  const input = formatPrice(model.inputPricePerMTok, i18n.language);
  const output = formatPrice(model.outputPricePerMTok, i18n.language);
  if (!input && !output) return <span className={className ?? 'text-fg-muted'}>{t('free')}</span>;
  return (
    <span className={className}>
      {input ?? t('free')}
      <span className="text-fg-muted"> / </span>
      {output ?? t('free')}
    </span>
  );
}
