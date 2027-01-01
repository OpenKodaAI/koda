import { Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ComingSoon, Page, PageBody, PageHeader, Tabs } from '@/design-system/primitives';
import { useWorkflow } from '@/services';
import { usePageTab } from '@/shared/layout';
import { LoadError } from '../../components/LoadError';
import { AutomationsTab } from '../automations/AutomationsTab';
import { LabelsTab } from '../labels/LabelsTab';
import { StatusesTab } from '../statuses/StatusesTab';
import { useWorkflowTab, workflowTabs, type WorkflowTab } from './use-workflow-tab';
import { WorkflowSkeleton } from './WorkflowSkeleton';

/** `/tasks/workflow`: how the team's tasks move — states, labels and automations. */
export function WorkflowPage() {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  usePageTab({ title: t('workflow.title'), icon: <Settings2 strokeWidth={1.75} /> });
  const data = useWorkflow();
  const [tab, setTab] = useWorkflowTab();
  const ready = data.data !== undefined;

  return (
    <Page>
      <PageHeader
        title={t('workflow.title')}
        back={{ label: t('workflow.back'), onClick: () => void navigate('/tasks') }}
        tabs={
          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as WorkflowTab)}
            label={t('workflow.tabs.label')}
            items={workflowTabs.map((value) => ({
              value,
              label: t(`workflow.tabs.${value}`),
            }))}
          />
        }
      />
      <PageBody className="max-w-190 px-8 pt-8 pb-16">
        <div role="tabpanel" aria-label={t(`workflow.tabs.${tab}`)}>
          {data.status === 'unavailable' ? (
            <ComingSoon />
          ) : !ready && data.status === 'error' ? (
            <LoadError error={data.error} onRetry={() => void data.refetch()} />
          ) : !ready ? (
            <WorkflowSkeleton />
          ) : tab === 'statuses' ? (
            <StatusesTab />
          ) : tab === 'labels' ? (
            <LabelsTab />
          ) : (
            <AutomationsTab />
          )}
        </div>
      </PageBody>
    </Page>
  );
}
