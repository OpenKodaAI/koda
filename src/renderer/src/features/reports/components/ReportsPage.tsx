import { ChartColumn } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Page, PageBody, PageHeader, TabPanel, TabPanels, Tabs } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { RightPanelContent, usePageBar, usePageTab } from '@/shared/layout';
import { BreakdownTab } from '../breakdown/BreakdownTab';
import { isEmptyReport } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { useNames } from '../lib/use-names';
import { LimitsTab } from '../limits/LimitsTab';
import { OverviewTab } from '../overview/OverviewTab';
import { SessionsTab } from '../sessions/SessionsTab';
import { BudgetDialog } from '../overview/BudgetDialog';
import { ReportsActions, ReportsRange } from './ReportsActions';
import { ReportsEmpty } from './ReportsEmpty';
import { ReportsRightPanel } from './ReportsRightPanel';
import { ReportsState } from './ReportsState';

type ReportTab = 'overview' | 'models' | 'agents' | 'sessions' | 'limits';
const TABS: ReportTab[] = ['overview', 'models', 'agents', 'sessions', 'limits'];

export function ReportsPage() {
  const { t } = useTranslation('reports');
  usePageTab({ title: t('title'), icon: <ChartColumn strokeWidth={1.75} /> });
  const range = useReportsStore((s) => s.range);
  const filters = useReportsStore((s) => s.filters);
  const [tab, setTab] = useState<ReportTab>('overview');
  const names = useNames();
  const phone = usePageBar() !== null;

  const query = useQuery('reports.usage', { range, ...filters });
  const report = query.data;
  const shown = report && !isEmptyReport(report) ? report : undefined;

  const body = () => {
    if (tab === 'limits') return <LimitsTab />;
    if (!report) return <ReportsState query={query} />;
    if (!shown) return <ReportsEmpty />;
    return (
      <TabPanels value={tab}>
        <TabPanel value="overview">
          <OverviewTab report={shown} names={names} />
        </TabPanel>
        <TabPanel value="models">
          <BreakdownTab kind="models" report={shown} names={names} />
        </TabPanel>
        <TabPanel value="agents">
          <BreakdownTab kind="agents" report={shown} names={names} />
        </TabPanel>
        <TabPanel value="sessions">
          <SessionsTab names={names} />
        </TabPanel>
      </TabPanels>
    );
  };

  return (
    <Page className="@container/reports">
      <PageHeader
        title={t('title')}
        // The limits are what the providers say now: no range, no filter and nothing to export.
        actions={
          tab === 'limits' ? undefined : (
            <ReportsActions report={report} pending={query.refetching} />
          )
        }
        search={phone && tab !== 'limits' ? <ReportsRange fullWidth /> : undefined}
        tabs={
          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as ReportTab)}
            items={TABS.map((value) => ({ value, label: t(`tabs.${value}`) }))}
            label={t('title')}
          />
        }
      />
      <PageBody maxWidth="lg" className="px-6 pt-6 pb-16">
        <div aria-busy={query.status === 'loading' || query.refetching}>{body()}</div>
      </PageBody>
      {report ? <BudgetDialog budget={report.budget} /> : null}
      {shown ? (
        <RightPanelContent kind="overview">
          <ReportsRightPanel report={shown} names={names} />
        </RightPanelContent>
      ) : null}
    </Page>
  );
}
