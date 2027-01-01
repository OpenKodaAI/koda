import { Coins } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AnimatedNumber } from '@/design-system/primitives';
import type { StatusSnapshotEntity } from '@/services';
import { formatCost, formatTokens } from '@/shared/lib/format';
import { todayMark } from '../lib/counts';
import { StatusItem } from './StatusItem';
import { TodayPopover } from './TodayPopover';

export interface TodayItemProps {
  status: StatusSnapshotEntity;
  now: number;
  measure?: boolean;
}

/** `$14.62`: the money billed today ("—" when unknown), or the tokens while nothing was billed. */
export function TodayItem({ status, now, measure }: TodayItemProps) {
  const { todayTokens: tokens, todayCostUsd: costUsd } = status;
  const { unpricedRequests, estimatedRequests } = status.today;
  const { t, i18n } = useTranslation('statusbar');
  const mark = todayMark({ unpricedRequests, estimatedRequests });
  const cost = (value: number) => `${mark}${formatCost(value, i18n.language)}`;

  const amount = (value: number) =>
    `${estimatedRequests > 0 ? '~' : ''}${formatTokens(value, i18n.language)} ${t('today.tokens')}`;
  // One number: the bill. With nothing billed (a subscription), the tokens say how much was used.
  const tokensShown = costUsd === 0 && tokens > 0;

  // No aria-label: the numbers tween, and a label built from the final value would not match
  // the text on screen mid-tween. The button is named by its own text, prefixed for context.
  return (
    <StatusItem measure={measure} align="end" popover={<TodayPopover status={status} now={now} />}>
      <Coins strokeWidth={1.75} />
      {measure ? null : <span className="sr-only">{t('today.label')}: </span>}
      {tokensShown ? (
        <span className="tabular">
          {measure ? (
            amount(tokens)
          ) : (
            <AnimatedNumber value={tokens} format={(value) => amount(value)} />
          )}
        </span>
      ) : measure ? null : (
        <span className="sr-only">{amount(tokens)}, </span>
      )}
      {measure ? null : (
        <span className="sr-only">
          {unpricedRequests > 0 ? `${t('today.partialShort')} ` : ''}
          {estimatedRequests > 0 ? t('today.estimatedShort') : ''}
        </span>
      )}
      {costUsd === null ? (
        <span className="tabular">—</span>
      ) : costUsd === 0 && tokensShown ? (
        <span className="sr-only">{cost(0)}</span>
      ) : measure ? (
        <span className="tabular">{cost(costUsd)}</span>
      ) : (
        <AnimatedNumber value={costUsd} format={cost} />
      )}
    </StatusItem>
  );
}
