import { useTranslation } from 'react-i18next';
import type { ID } from '@/domain';
import type { AccountView } from '@/services/integrations';
import { PostgresStatus } from './PostgresStatus';
import { useAgentViews } from '@/services/agents';
import { ComingSoon, Skeleton } from '@/design-system/primitives';
import { AgentPicker } from './AgentPicker';
import { SuccessCheck } from './SuccessCheck';

export interface ConnectSuccessStepProps {
  /** The account that was added or signed in again. */
  account: AccountView;
  picked: ID[];
  onPickedChange: (value: ID[]) => void;
}

/** Step 3: connected; choose which agents may use this account. */
export function ConnectSuccessStep({ account, picked, onPickedChange }: ConnectSuccessStepProps) {
  const { t } = useTranslation('integrations');
  const agents = useAgentViews();

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-center gap-2 pt-2 text-center">
        <SuccessCheck />
        <p className="text-sm text-fg-muted">
          {t('connect.connectedAs', {
            account: [account.name, account.handle].filter(Boolean).join(' · '),
          })}
        </p>
        <PostgresStatus postgres={account.postgres} />
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <p className="text-xs font-medium text-fg-secondary">{t('connect.chooseAgents')}</p>
          <span className="text-xs text-fg-muted tabular">
            {t('connect.selected', { count: picked.length })}
          </span>
        </div>
        {agents.status === 'ready' ? (
          <AgentPicker
            agents={agents.data}
            value={picked}
            onValueChange={onPickedChange}
            label={t('connect.chooseAgents')}
          />
        ) : agents.status === 'loading' ? (
          <Skeleton lines={2} />
        ) : (
          <ComingSoon />
        )}
      </div>
    </div>
  );
}
