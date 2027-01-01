import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/design-system/primitives';
import { capRows, type AgentsSummary } from '../lib/summary';
import { SectionHeading } from './SectionHeading';
import { Teammate } from './Teammate';

export interface TeamStageProps {
  summary: AgentsSummary;
  /** Room for one line of teammates. */
  max: number;
  still?: boolean;
}

/** The team side by side, who needs you first. Each one opens its chat. Narrow: one line to swipe. */
export function TeamStage({ summary, max, still }: TeamStageProps) {
  const { t } = useTranslation('home');
  const { shown, more } = capRows(summary.team, max);

  return (
    <section aria-labelledby="home-agents" className="flex min-w-0 flex-col gap-2">
      <SectionHeading id="home-agents" title={t('agents.title')} to="/agents" />
      {summary.team.length === 0 ? (
        <Button asChild size="sm" className="self-start" icon={<Plus strokeWidth={1.75} />}>
          <Link to="/agents/new">{t('agents.create')}</Link>
        </Button>
      ) : (
        <ul className="-mx-2 flex snap-x [scrollbar-width:none] gap-1 overflow-x-auto @3xl/home:grid @3xl/home:grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] @3xl/home:overflow-visible">
          {shown.map((entry) => (
            <Teammate key={entry.agent.id} entry={entry} still={still} />
          ))}
          {more > 0 ? (
            <li className="flex min-w-25 flex-1">
              <Link
                to="/agents"
                className="flex flex-1 items-center justify-center rounded-lg text-xs text-fg-muted transition-colors duration-(--duration-fast) outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t('agents.more', { count: more })}
              </Link>
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
}
