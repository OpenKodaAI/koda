import { Play, Workflow } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router';
import {
  Button,
  ComingSoon,
  EmptyState,
  Page,
  PageBody,
  PageHeader,
  type PageHeaderProps,
  Skeleton,
} from '@/design-system/primitives';
import { AgentAvatar } from '@/design-system/mascots';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { coreEntityId, legacyEntityId, usePagedQuery, type AgentView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useAutomationCommands } from '../data/use-automation-commands';
import {
  automationInput,
  useAgentDirectory,
  useAutomation,
  type AutomationDetail,
} from '../data/use-automations';
import { isActive } from '../lib/stats';
import { AutomationEditor } from './AutomationEditor';
import { AutomationMenu } from './AutomationMenu';
import { AutomationSwitch } from './AutomationSwitch';
import { AutomationsSkeleton } from './AutomationsSkeleton';
import { AutomationsSidePanel } from './AutomationsSidePanel';
import { AutomationSummary } from './AutomationSummary';
import { useTriggerLabel } from './use-trigger-label';

const RUNS_PAGE = 50;

/** `/automations/:automationId` — configuration on the left, runs on the right. */
export function AutomationDetailPage() {
  const { t } = useTranslation('automations');
  const navigate = useNavigate();
  const { automationId: given = '' } = useParams<{ automationId: string }>();
  // Links of the demo data name an automation by its slug.
  const automationId = given.startsWith('rtn_') ? given : coreEntityId('aut', given);
  const { agents, byId, ready } = useAgentDirectory();
  const { status, data: automation, error, refetch } = useAutomation(automationId);
  const running = automation?.runs.some(isActive) ?? false;

  usePageTab({
    title: automation?.name ?? t('title'),
    icon: <Workflow strokeWidth={1.75} />,
    state: running ? 'working' : undefined,
  });

  const back = { label: t('detail.back'), onClick: () => void navigate('/automations') };

  // A routine is a row of its agent's screen (L18 §9).
  if (automation?.id.startsWith('rtn_') && automation.agentId)
    return (
      <Navigate replace to={`/agents/${legacyEntityId(automation.agentId)}?section=routines`} />
    );

  if (automation && ready)
    return (
      <Detail
        key={automation.id}
        automation={automation}
        agents={agents}
        agent={byId.get(automation.agentId ?? '')}
        back={back}
      />
    );

  if (status === 'unavailable')
    return (
      <Page>
        <PageHeader title={t('title')} back={back} />
        <ComingSoon fill />
      </Page>
    );

  if (!error)
    return (
      <Page>
        <PageHeader title={<Skeleton className="h-4 w-40" />} back={back} />
        <PageBody>
          <AutomationsSkeleton />
        </PageBody>
      </Page>
    );

  // An address with something else in place of an id names no automation either.
  const missing = ['rpc.not_found', 'rpc.invalid_input'].includes(error.code);
  return (
    <Page>
      <PageHeader title={t('title')} back={back} />
      <EmptyState
        className="flex-1"
        title={t(missing ? 'detail.notFound' : 'failed')}
        description={missing ? t('detail.notFoundHint') : translateMessage(error.messageRef)}
        action={
          missing ? (
            <Button onClick={() => navigate('/automations')}>{t('detail.back')}</Button>
          ) : (
            <Button onClick={() => void refetch()}>{t('common:actions.retry')}</Button>
          )
        }
      />
    </Page>
  );
}

interface DetailProps {
  automation: AutomationDetail;
  agents: AgentView[];
  agent: AgentView | undefined;
  back: PageHeaderProps['back'];
}

function Detail({ automation, agents, agent, back }: DetailProps) {
  const { t } = useTranslation('automations');
  const triggerLabel = useTriggerLabel();
  const { runNow } = useAutomationCommands();
  const [starting, setStarting] = useState(false);
  const runs = usePagedQuery('automations.runs', {
    ...automationInput(automation.id),
    limit: RUNS_PAGE,
  });
  const running = automation.runs.some(isActive);

  return (
    <Page>
      <PageHeader
        back={back}
        title={automation.name}
        description={
          <span className="flex min-w-0 items-center gap-1.5">
            {agent ? (
              <AgentAvatar
                agent={agent}
                size="sm"
                showStatus={false}
                animated={false}
                label={null}
              />
            ) : null}
            {agent?.name ?? t('form.agentMissing')} · {triggerLabel(automation)}
          </span>
        }
        actions={
          <>
            <AutomationSwitch automation={automation} reviewed className="mr-2" />
            <Button
              size="sm"
              variant="secondary"
              icon={<Play strokeWidth={1.75} />}
              loading={starting}
              disabled={running || starting}
              onClick={() => {
                setStarting(true);
                void runNow(automation).finally(() => setStarting(false));
              }}
            >
              {t('menu.runNow')}
            </Button>
            <AutomationMenu automation={automation} showEdit={false} />
          </>
        }
      />
      <PageBody className="px-6 pt-4 pb-16">
        <AutomationEditor automation={automation} agents={agents} runs={runs} />
      </PageBody>
      <RightPanelContent kind="overview">
        <AutomationSummary automation={automation} agents={agents} />
        <AutomationsSidePanel
          automations={[automation]}
          runs={runs.status === 'ready' ? { items: runs.items, more: runs.hasMore } : undefined}
        />
      </RightPanelContent>
    </Page>
  );
}
