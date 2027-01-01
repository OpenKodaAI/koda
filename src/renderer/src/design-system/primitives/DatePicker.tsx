import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '@/shared/lib/cn';
import { createDates } from '@/shared/lib/dates';
import { useDates } from '@/shared/preferences';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { controlFrame, controlSize, type ControlSize } from './Input';
import { Popover } from './Popover';

export interface DatePickerLabels {
  previousMonth: string;
  nextMonth: string;
  today: string;
  clear: string;
}

export interface DatePickerProps {
  /** Calendar day as `YYYY-MM-DD`. */
  value?: string;
  onValueChange: (value: string | undefined) => void;
  id?: string;
  placeholder?: string;
  size?: ControlSize;
  labels?: Partial<DatePickerLabels>;
  /** Hide "Clear" when the date is required. */
  clearable?: boolean;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}

const defaults: DatePickerLabels = {
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  today: 'Today',
  clear: 'Clear',
};

const pad = (value: number) => String(value).padStart(2, '0');
const toKey = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const fromKey = (key: string) => {
  const [year = 1970, month = 1, day = 1] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
};

/** The weeks of a month, Sunday first, padded with the neighbouring months' days. */
export function monthGrid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  const weeks = Math.ceil((first.getDay() + new Date(year, month + 1, 0).getDate()) / 7);
  return Array.from(
    { length: weeks * 7 },
    (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index),
  );
}

/**
 * Date field with its own calendar, so the value, month and weekdays follow the app language
 * instead of the operating system's.
 */
export function DatePicker({
  value,
  onValueChange,
  id,
  placeholder,
  size = 'md',
  labels,
  clearable = true,
  disabled,
  className,
  'aria-label': ariaLabel,
}: DatePickerProps) {
  const dates = useDates();
  const text = { ...defaults, ...labels };
  const [open, setOpen] = useState(false);
  const selected = value ? fromKey(value) : undefined;
  const [cursor, setCursor] = useState(() => selected ?? new Date());
  const grid = useRef<HTMLDivElement>(null);
  const todayKey = dates.dayKey(new Date());

  // The days of the grid are dates of this computer, and only their names are shown.
  const names = createDates({ locale: dates.locale });

  const days = monthGrid(cursor.getFullYear(), cursor.getMonth());
  const focusKey = toKey(cursor);

  const move = (next: Date) => {
    setCursor(next);
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLElement>(`[data-day="${toKey(next)}"]`)?.focus(),
    );
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    move(new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + step));
  };

  const pick = (next: string | undefined) => {
    onValueChange(next);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setCursor(selected ?? new Date());
        setOpen(next);
      }}
      align="start"
      className="w-64 p-2"
      trigger={
        <button
          type="button"
          id={id}
          disabled={disabled}
          aria-label={ariaLabel}
          className={cn(
            controlFrame({ focus: 'self' }),
            controlSize[size],
            'flex items-center justify-between gap-2 text-left disabled:pointer-events-none disabled:opacity-50',
            className,
          )}
        >
          <span className={cn('truncate', !selected && 'text-fg-faint')}>
            {value ? dates.in('UTC').date(value) : placeholder}
          </span>
          <Calendar strokeWidth={1.75} aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
        </button>
      }
    >
      <div className="flex items-center gap-1 pb-1.5">
        <span className="flex-1 pl-1.5 text-sm font-medium text-fg first-letter:uppercase">
          {names.words(cursor, { month: 'long', year: 'numeric' })}
        </span>
        <IconButton
          label={text.previousMonth}
          size="sm"
          onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}
        >
          <ChevronLeft strokeWidth={1.75} />
        </IconButton>
        <IconButton
          label={text.nextMonth}
          size="sm"
          onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}
        >
          <ChevronRight strokeWidth={1.75} />
        </IconButton>
      </div>
      <div className="grid grid-cols-7 text-center text-2xs text-fg-muted">
        {days.slice(0, 7).map((day) => (
          <span key={day.getDay()} title={names.words(day, { weekday: 'long' })} className="py-1">
            {names.words(day, { weekday: 'narrow' })}
          </span>
        ))}
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- arrow keys move between the day buttons inside */}
      <div ref={grid} className="grid grid-cols-7" onKeyDown={onKeyDown}>
        {days.map((day) => {
          const key = toKey(day);
          const outside = day.getMonth() !== cursor.getMonth();
          const isSelected = key === value;
          return (
            <button
              key={key}
              type="button"
              data-day={key}
              tabIndex={key === focusKey ? 0 : -1}
              aria-label={names.words(day, { dateStyle: 'full' })}
              aria-pressed={isSelected}
              aria-current={key === todayKey ? 'date' : undefined}
              onClick={() => pick(key)}
              className={cn(
                'flex size-8 items-center justify-center justify-self-center rounded-md text-xs tabular outline-none',
                'hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring',
                outside ? 'text-fg-faint' : 'text-fg-secondary',
                key === todayKey && !isSelected && 'font-semibold text-fg',
                isSelected && 'bg-accent font-medium text-accent-fg hover:bg-accent',
              )}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between pt-1.5">
        <Button variant="ghost" size="sm" onClick={() => pick(todayKey)}>
          {text.today}
        </Button>
        {clearable && value ? (
          <Button variant="ghost" size="sm" onClick={() => pick(undefined)}>
            {text.clear}
          </Button>
        ) : null}
      </div>
    </Popover>
  );
}
