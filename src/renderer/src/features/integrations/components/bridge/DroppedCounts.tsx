import { useTranslation } from 'react-i18next';
import { formatNumber } from '@/shared/lib/format';
import { Link } from 'react-router';
import type { OutputOf } from '@/services/procedures';

const REASONS = ['unpaired', 'audience', 'rate', 'agent-archived', 'kill-switch'] as const;

interface Props {
  dropped: OutputOf<'bridge.pairings'>['dropped'];
  agentId: string | undefined;
}

/** Messages that started nothing, by reason. The one for the audience leads to its setting. */
export function DroppedCounts({ dropped, agentId }: Props) {
  const { t, i18n } = useTranslation('integrations');
  const rows = REASONS.flatMap((reason) => {
    const count = dropped[reason] ?? 0;
    return count > 0 ? [{ reason, count }] : [];
  });
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="font-medium">{t('bridge.dropped')}</h4>
      <ul className="flex flex-col gap-1 text-fg-secondary">
        {rows.map(({ reason, count }) => (
          <li key={reason} className="flex flex-wrap gap-x-2">
            <span className="tabular">{formatNumber(count, i18n.language)}</span>
            <span>{t(`bridge.reason.${reason}`)}</span>
            {reason === 'audience' && agentId ? (
              <Link
                to={`/agents/${agentId}?section=permissions`}
                className="underline underline-offset-2"
              >
                {t('bridge.openAudience')}
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
