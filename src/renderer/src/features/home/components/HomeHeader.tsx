import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { conceptIcons } from '@/design-system/icons';
import { Reveal } from '@/design-system/motion';
import { Button } from '@/design-system/primitives';
import { useDates } from '@/shared/preferences';
import { factLink } from '../lib/styles';
import { dayPart, firstName, type TightestLimit } from '../lib/summary';
import { LimitFact } from './LimitFact';

export interface HomeHeaderProps {
  name: string;
  now: Date;
  /** Money billed today, already written out: "—" when no call has a price. */
  cost: string;
  /** The plan limit closest to running out, if any provider has one. */
  limit?: TightestLimit;
}

/** Greeting and date on the left; today's spend, the plan limit and the one action on the right. */
export function HomeHeader({ name, now, cost, limit }: HomeHeaderProps) {
  const { t, i18n } = useTranslation('home');
  const dates = useDates();
  const date = dates.words(now, { weekday: 'long', month: 'long', day: 'numeric' });
  const day = date.charAt(0).toLocaleUpperCase(i18n.language) + date.slice(1);
  const Spend = conceptIcons.spend;

  return (
    <Reveal>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="text-2xl font-semibold tracking-tight text-fg">
            {t(`greeting.${dayPart(dates.hourOf(now))}`, { name: firstName(name) })}
          </h1>
          <p className="text-sm text-fg-muted">{day}</p>
        </div>
        {/* Narrow: the facts go under the greeting, and the action stays next to it. */}
        <div className="order-last -ml-2 flex w-full flex-wrap items-center gap-1 @2xl/home:order-none @2xl/home:ml-0 @2xl/home:w-auto">
          {limit ? <LimitFact limit={limit} /> : null}
          <Link to="/reports" className={factLink}>
            <Spend aria-hidden strokeWidth={1.75} className="size-4 text-fg-muted" />
            {t('summary.spent', { cost })}
          </Link>
        </div>
        <Button asChild variant="primary" icon={<Plus strokeWidth={1.75} />}>
          <Link to="/tasks?new=1">{t('actions.newTask')}</Link>
        </Button>
      </header>
    </Reveal>
  );
}
