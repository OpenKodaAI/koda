import { Bot } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { Button, EmptyState, Page, PageBody } from '@/design-system/primitives';
import { Mascot, MascotLoader } from '@/design-system/mascots';
import { usePageTab } from '@/shared/layout';
import { useAgent } from '../store/use-agents';
import { AgentEditor } from './AgentEditor';

export function AgentEditorPage() {
  const { t } = useTranslation('agents');
  const { agentId = '' } = useParams();
  const agent = useAgent(agentId);
  usePageTab({
    title: agent.data?.name ?? t('title'),
    icon: agent.data ? (
      <Mascot spec={agent.data.mascot} size="xs" animated={false} />
    ) : (
      <Bot strokeWidth={1.75} />
    ),
  });

  if (agent.status === 'loading') {
    return (
      <Page>
        <MascotLoader variant="page" />
      </Page>
    );
  }

  if (!agent.data) {
    return (
      <Page>
        <PageBody>
          <EmptyState
            icon={
              <Mascot
                spec={{ seed: agentId, shape: 'bean', hue: 'iris', accessory: 'none' }}
                mood="error"
                size="2xl"
              />
            }
            title={t('editor.notFound')}
            description={t('editor.notFoundHint')}
            action={
              <Button asChild variant="primary">
                <Link to="/agents">{t('editor.backToAgents')}</Link>
              </Button>
            }
          />
        </PageBody>
      </Page>
    );
  }

  return <AgentEditor key={agent.data.id} agent={agent.data} />;
}
