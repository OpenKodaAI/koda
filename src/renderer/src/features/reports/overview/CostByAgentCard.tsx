import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AgentAvatar, mascotHueColor } from '@/design-system/mascots';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/design-system/primitives';
import type { UsageBreakdownRow } from '@/services';
import { moneyOf, type MoneyBasis } from '../lib/report-utils';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';
import { ShareBar } from '../components/ShareBar';

export interface CostByAgentCardProps {
  rows: UsageBreakdownRow[];
  basis: MoneyBasis;
  names: Names;
  animationKey: string;
}

const LINE =
  '-mx-2 grid h-9 grid-cols-[8rem_minmax(0,1fr)_4.5rem] items-center gap-3 rounded-md px-2';

/** Horizontal bars, one per agent, scaled to the most expensive one. */
export function CostByAgentCard({ rows, basis, names, animationKey }: CostByAgentCardProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const max = Math.max(...rows.map((row) => moneyOf(row, basis) ?? 0), 0.0001);

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{t('overview.costByAgent')}</CardTitle>
          <CardDescription>{t(`basis.${basis}`)}</CardDescription>
        </div>
      </CardHeader>
      <CardBody className="flex flex-col gap-1">
        {rows.map((row) => {
          const agent = names.agent(row.id);
          const line = (
            <>
              <span className="flex min-w-0 items-center gap-2">
                {agent ? (
                  <AgentAvatar
                    agent={agent}
                    size="sm"
                    showStatus={false}
                    animated={false}
                    label={null}
                  />
                ) : null}
                <span className="truncate text-sm text-fg">{names.agentRow(row)}</span>
              </span>
              <ShareBar
                key={animationKey}
                value={(moneyOf(row, basis) ?? 0) / max}
                color={agent ? mascotHueColor(agent.mascot.hue, { l: 0.72, c: 0.13 }) : undefined}
              />
              <span className="text-right font-mono text-xs text-fg tabular">
                {f.money(moneyOf(row, basis), row)}
              </span>
            </>
          );
          return agent ? (
            <Link
              key={row.id}
              to={`/agents/${agent.id}`}
              className={`${LINE} transition-colors duration-(--duration-fast) hover:bg-hover`}
            >
              {line}
            </Link>
          ) : (
            <div key={row.id} className={LINE}>
              {line}
            </div>
          );
        })}
      </CardBody>
    </Card>
  );
}
