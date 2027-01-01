import { useTranslation } from 'react-i18next';
import { useAnsweredBy, useQuery } from '@/services';

/** "Answered on <device>" (L24 §9), for an approval that somebody answered elsewhere. */
export function AnsweredBy({ approvalId }: { approvalId: string }) {
  const { t } = useTranslation();
  const isApproval = approvalId.startsWith('apr_');
  const approval = useQuery(
    'approvals.get',
    { approvalId: approvalId as `apr_${string}` },
    { enabled: isApproval },
  );
  const by = useAnsweredBy(approval.data);
  if (!by) return null;
  return (
    <span className="shrink-0 text-xs text-fg-muted">
      {by.at !== 'device'
        ? t(`pwa.answer.by.${by.at}`)
        : by.name
          ? t('pwa.answer.by.device', { name: by.name })
          : t('pwa.answer.by.otherDevice')}
    </span>
  );
}
