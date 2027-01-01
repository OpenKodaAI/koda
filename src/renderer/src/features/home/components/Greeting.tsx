import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { dayPart, firstName } from '../lib/summary';

/** `Good afternoon, Maya`, and the day at the end of the line. */
export function Greeting({ name, now }: { name: string; now: Date }) {
  const { t, i18n } = useTranslation('home');
  const dates = useDates();
  const date = dates.words(now, { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h1 className="text-2xl font-semibold tracking-tight text-fg">
        {t(`greeting.${dayPart(dates.hourOf(now))}`, { name: firstName(name) })}
      </h1>
      <p className="text-sm text-fg-muted">
        {date.charAt(0).toLocaleUpperCase(i18n.language) + date.slice(1)}
      </p>
    </header>
  );
}
