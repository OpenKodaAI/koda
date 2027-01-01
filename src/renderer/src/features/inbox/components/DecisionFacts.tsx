import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { useHostName } from '@/features/hosts';
import type { ApprovalCardView } from '@/services';

export interface DecisionFactsProps {
  card: ApprovalCardView;
  noSandbox: boolean;
}

/** What an approval is about: why it asks, its target and details, and when it ends (L09 §5.8). */
export function DecisionFacts({ card, noSandbox }: DecisionFactsProps) {
  const { t } = useTranslation('inbox');
  const dates = useDates();
  const { target, reasons, expiresAt } = card;
  const says = card.details.filter((row) => row.value === '');
  const details = card.details.filter((row) => row.value !== '');
  const host = useHostName()(card.hostId);
  const rows = [
    ...(card.hostId && !details.some((row) => row.value === host)
      ? [{ label: t('decision.host'), value: host }]
      : []),
    ...(target && !details.some((row) => row.value === target)
      ? [{ label: t('decision.target'), value: target }]
      : []),
    ...details,
    ...(expiresAt
      ? [
          {
            label: t('decision.expires'),
            value: dates.dateTime(expiresAt),
          },
        ]
      : []),
  ];
  if (!rows.length && !says.length && !reasons.length && !noSandbox) return null;
  return (
    <div className="flex flex-col gap-2 text-sm">
      {noSandbox ? <p className="font-medium text-warning">{t('decision.noSandbox')}</p> : null}
      {says.map(({ label }) => (
        <p key={label} className="font-medium text-warning">
          {label}
        </p>
      ))}
      {reasons.map((reason) => (
        <p key={reason} className="text-fg-secondary">
          {reason}
        </p>
      ))}
      {rows.length ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {rows.map((row, index) => (
            <div key={index} className="contents">
              <dt className="text-fg-muted">{row.label}</dt>
              <dd className="break-words whitespace-pre-wrap text-fg-secondary">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
