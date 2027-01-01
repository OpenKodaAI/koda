import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Agent } from '@/domain';
import { ComingSoon, Skeleton } from '@/design-system/primitives';
import { useQuery } from '@/services/data/hooks';
import type { AccountView, CatalogueItem } from '@/services/integrations';
import { DrawerSection } from '../DrawerSection';
import { BridgeLimits } from './BridgeLimits';
import { BridgeState } from './BridgeState';
import { DroppedCounts } from './DroppedCounts';
import { PairedPeople } from './PairedPeople';
import { VoiceNotes } from './VoiceNotes';
import { WhatsappTemplate } from './WhatsappTemplate';

const BRIDGES: ReadonlySet<string> = new Set(['telegram', 'discord', 'whatsapp']);
export const isBridge = (id: string) => BRIDGES.has(id);

interface Props {
  integration: CatalogueItem;
  account: AccountView;
  agents: Agent[];
}

/** Who may talk to the agent of one Telegram, Discord or WhatsApp account (L18 §5.14, §9). */
export function BridgePanel({ integration, account, agents }: Props) {
  const { t } = useTranslation('integrations');
  const query = useQuery('bridge.pairings', { accountId: account.id });
  const agent = agents.find(({ id }) => id === account.agentIds[0]);
  const title =
    integration.accounts.length > 1
      ? t('bridge.titleOf', { account: account.handle })
      : t('bridge.title');
  return (
    <DrawerSection title={title}>
      {query.status === 'loading' ? (
        <Skeleton lines={3} />
      ) : query.status !== 'ready' || !query.data ? (
        <ComingSoon errorKey={query.error?.code} onRetry={query.refetch} />
      ) : (
        <div className="flex flex-col gap-5 rounded-lg border border-line p-4 text-sm">
          <BridgeState vendor={integration.id} account={account} bridge={query.data} />
          {agent ? (
            <p className="text-fg-secondary">
              {t('bridge.agent', { agent: agent.name })}{' '}
              <Link to={`/agents/${agent.id}`} className="underline underline-offset-2">
                {t('bridge.openAgent')}
              </Link>
            </p>
          ) : account.agentIds.length > 0 ? (
            // The list of agents has everyone but the archived ones.
            <p className="text-warning">{t('bridge.agentArchived')}</p>
          ) : null}
          <PairedPeople accountId={account.id} people={query.data.pairings} agent={agent} />
          <DroppedCounts dropped={query.data.dropped} agentId={agent?.id} />
          <BridgeLimits settings={query.data.settings} />
          <VoiceNotes settings={query.data.settings} agentId={agent?.id} />
          {integration.id === 'whatsapp' ? (
            <WhatsappTemplate settings={query.data.settings} />
          ) : null}
        </div>
      )}
    </DrawerSection>
  );
}
