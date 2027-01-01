import { useTranslation } from 'react-i18next';
import { AgentSelect } from '../components/AgentSelect';
import { SettingRow } from '../components/SettingRow';
import { useAgentRows } from '../lib/use-agent-rows';

export interface LeadRowProps {
  leadId: unknown;
  write: (rowId: string, key: string, value: unknown) => Promise<boolean>;
}

/** Which agent routes work nobody was picked for (L10 §5.11). A paused lead is named as paused. */
export function LeadRow({ leadId, write }: LeadRowProps) {
  const { t } = useTranslation('settings');
  const agents = useAgentRows();
  const lead = agents?.find(({ id }) => id === leadId);
  const paused = lead?.view.state === 'paused';
  return (
    <SettingRow
      id="workspaceLead"
      below={
        paused ? (
          <p className="text-xs text-warning">
            {t('agentSettings.lead.paused', { name: lead.view.name })}
          </p>
        ) : null
      }
    >
      {agents?.length === 0 ? (
        <span className="text-xs text-fg-muted">{t('agentSettings.lead.none')}</span>
      ) : (
        <AgentSelect
          agents={agents ?? []}
          value={lead?.id ?? ''}
          onChange={(id) => void write('workspaceLead', 'workspace.leadAgentId', id)}
          placeholder={t('agentSettings.lead.choose')}
          note={({ view }) =>
            view.state === 'paused' ? t('agentSettings.pausedAgent') : undefined
          }
          disabled={!agents}
          aria-label={t('rows.workspaceLead.label')}
          className="w-52"
        />
      )}
    </SettingRow>
  );
}
