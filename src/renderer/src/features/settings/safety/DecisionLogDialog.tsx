import { useTranslation } from 'react-i18next';
import { Badge, Button, Dialog, Timestamp } from '@/design-system/primitives';
import { type OutputOf, usePagedQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { ExportLog } from '../components/ExportLog';
import { useAgentRows } from '../lib/use-agent-rows';
import { decisionCsv } from './decision-csv';
import { GroupNotice } from './GroupNotice';

const TONE = { allow: 'success', ask: 'warning', deny: 'danger' } as const;

/** The newest decisions first: who asked for what, the answer, and why. */
export function DecisionLogDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('settings');
  const log = usePagedQuery('guardrails.audit', {});
  const agents = useAgentRows() ?? [];
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      size="lg"
      title={t('rows.decisionLog.label')}
      closeLabel={t('common:actions.close')}
      footer={
        log.items.length > 0 ? (
          <ExportLog
            path="guardrails.audit"
            file="koda-decisions.csv"
            table={(read) =>
              decisionCsv(read as (cursor?: string) => Promise<OutputOf<'guardrails.audit'>>)
            }
          />
        ) : undefined
      }
    >
      <GroupNotice query={log}>
        {log.items.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('safety.log.empty')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {log.items.map((row) => (
              <li key={row.id} className="flex flex-col gap-0.5 py-2">
                <div className="flex items-center gap-2 text-sm text-fg">
                  <Badge size="sm" dot tone={TONE[row.decision]}>
                    {t(`safety.log.decision.${row.decision}`)}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{row.toolName}</span>
                  <Timestamp date={row.at} className="text-xs" />
                </div>
                <p className="text-xs text-fg-muted">
                  {[
                    agents.find(({ id }) => id === row.agentId)?.view.name ??
                      t('safety.unknownAgent'),
                    row.unattended ? t('safety.log.unattended') : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {row.reasonCodes.length ? (
                  <p className="text-xs text-fg-secondary">
                    {row.reasonCodes
                      .map((code) => translateMessage({ key: `guardrails.reason.${code}` }))
                      .join(' ')}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {log.hasMore ? (
          <Button size="sm" variant="ghost" onClick={() => void log.fetchNext()}>
            {t('safety.more')}
          </Button>
        ) : null}
      </GroupNotice>
    </Dialog>
  );
}
