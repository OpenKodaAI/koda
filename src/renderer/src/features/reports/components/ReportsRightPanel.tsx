import { FolderGit2, FolderX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import type { UsageReport } from '@/services';
import { defaultBasis, moneyOf, sortable } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';
import { ShareBar } from './ShareBar';

export interface ReportsRightPanelProps {
  report: UsageReport;
  names: Names;
}

/** Side context: spend by project and the most expensive of the newest sessions. */
export function ReportsRightPanel({ report, names }: ReportsRightPanelProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const chosen = useReportsStore((s) => s.basis);
  const basis = chosen ?? defaultBasis(report);
  const top = [...report.sessions]
    .sort((a, b) => sortable(moneyOf(b, basis)) - sortable(moneyOf(a, basis)))
    .slice(0, 4);

  return (
    <div className="flex flex-col gap-6 p-3">
      <section className="flex flex-col gap-3">
        <h2 className="text-2xs font-medium text-fg-muted">
          {t('panel.byProject')} · {t(`basis.${basis}`)}
        </h2>
        {report.byProject.map((row) => {
          const Icon = row.id === 'none' || row.label === null ? FolderX : FolderGit2;
          return (
            <div key={row.id} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 text-sm">
                <Icon strokeWidth={1.75} className="size-3.5 text-fg-muted" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-secondary">
                  {names.projectRow(row)}
                </span>
                <span className="font-mono text-xs text-fg tabular">
                  {f.money(moneyOf(row, basis), row)}
                </span>
              </div>
              <ShareBar value={row.share[basis]} className="h-1" />
            </div>
          );
        })}
      </section>
      <section className="flex flex-col gap-1">
        <h2 className="mb-1 text-2xs font-medium text-fg-muted">
          {t('panel.topSessions')} · {t(`basis.${basis}`)}
        </h2>
        {top.map((session) => {
          const agent = names.agent(session.agentId);
          return (
            <div key={session.id} className="flex items-center gap-2 py-1">
              {agent ? (
                <AgentAvatar
                  agent={agent}
                  size="sm"
                  showStatus={false}
                  animated={false}
                  label={null}
                />
              ) : null}
              <span
                className="min-w-0 flex-1 truncate text-xs text-fg-secondary"
                title={session.title}
              >
                {session.title}
              </span>
              <span className="font-mono text-xs text-fg tabular">
                {f.cost(moneyOf(session, basis))}
              </span>
            </div>
          );
        })}
      </section>
      <p className="text-xs text-fg-muted">
        {t('panel.pricesNote')}{' '}
        <Link to="/providers" className="text-fg-secondary underline underline-offset-2">
          {t('panel.models')}
        </Link>
      </p>
    </div>
  );
}
