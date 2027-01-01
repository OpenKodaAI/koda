import { ImportAgent } from '../imports/AgentTransfer';
import { Bot, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { conceptIcons } from '@/design-system/icons';
import { Button, Page, PageBody, PageHeader, Tabs } from '@/design-system/primitives';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { useAgentList } from '../store/use-agents';
import { useTemplates } from '../store/use-templates';
import { AgentGrid } from './AgentGrid';
import { TeamPanel } from './TeamPanel';
import { TemplateGallery } from './TemplateGallery';

type AgentsTab = 'agents' | 'templates';

const SkillIcon = conceptIcons.skill;

export function AgentsPage() {
  const { t } = useTranslation('agents');
  usePageTab({ title: t('title'), icon: <Bot strokeWidth={1.75} /> });
  const [params, setParams] = useSearchParams();
  const tab: AgentsTab = params.get('tab') === 'templates' ? 'templates' : 'agents';
  const agents = useAgentList();
  const templates = useTemplates();

  return (
    <Page>
      <PageHeader
        title={t('title')}
        actions={
          <>
            <ImportAgent />
            <Button asChild variant="ghost" size="sm" icon={<SkillIcon strokeWidth={1.75} />}>
              <Link to="/agents/skills">{t('skills.title')}</Link>
            </Button>
            <Button asChild compact variant="primary" size="sm" icon={<Plus strokeWidth={1.75} />}>
              <Link to="/agents/new">{t('actions.new')}</Link>
            </Button>
          </>
        }
        tabs={
          // Templates are there once there is one.
          templates.data?.length || tab === 'templates' ? (
            <Tabs
              value={tab}
              onValueChange={(value) => setParams(value === 'templates' ? { tab: value } : {})}
              label={t('list.tabsLabel')}
              items={[
                { value: 'agents', label: t('list.yours'), count: agents.data?.length },
                { value: 'templates', label: t('list.templates'), count: templates.data?.length },
              ]}
            />
          ) : undefined
        }
      />
      <PageBody maxWidth="lg" className="px-6 pb-16">
        {tab === 'agents' ? <AgentGrid /> : <TemplateGallery />}
      </PageBody>
      <RightPanelContent kind="overview">
        <TeamPanel />
      </RightPanelContent>
    </Page>
  );
}
