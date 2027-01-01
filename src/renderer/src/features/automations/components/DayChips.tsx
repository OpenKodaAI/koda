import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { weekdayName } from '../lib/schedule';

export interface DayChipsProps {
  value: number[];
  onChange: (days: number[]) => void;
  /** Weekly picks exactly one day. */
  single?: boolean;
  id?: string;
  /** What the days are for, for a screen reader. */
  label?: string;
}

/** Monday-first toggle chips for days of the week. */
export function DayChips({ value, onChange, single, id, label }: DayChipsProps) {
  const { i18n } = useTranslation('automations');
  const order = [1, 2, 3, 4, 5, 6, 0];
  const toggle = (day: number) => {
    if (single) onChange([day]);
    else onChange(value.includes(day) ? value.filter((item) => item !== day) : [...value, day]);
  };
  return (
    <div id={id} role="group" aria-label={label} className="flex gap-1">
      {order.map((day) => {
        const on = value.includes(day);
        return (
          <button
            key={day}
            type="button"
            aria-pressed={on}
            title={weekdayName(day, i18n.language)}
            onClick={() => toggle(day)}
            className={cn(
              'size-10 rounded-full text-xs font-medium capitalize',
              'transition-colors duration-(--duration-fast)',
              on ? 'bg-accent text-accent-fg' : 'bg-control text-fg-muted hover:bg-control-hover',
            )}
          >
            {weekdayName(day, i18n.language, 'short').replace('.', '').slice(0, 3)}
          </button>
        );
      })}
    </div>
  );
}
