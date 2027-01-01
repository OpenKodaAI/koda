import type { TFunction } from 'i18next';
import { createDates, type Dates } from '@/shared/lib/dates';
import { currentDates } from '@/shared/preferences';

export type SchedulePreset = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'custom' | 'cron';

export const schedulePresets: SchedulePreset[] = [
  'hourly',
  'daily',
  'weekdays',
  'weekly',
  'custom',
  'cron',
];

/** A schedule as the form edits it. Days are 0 (Sunday) – 6 (Saturday). */
export interface ScheduleSpec {
  preset: SchedulePreset;
  hour: number;
  minute: number;
  days: number[];
  /** IANA zone, e.g. `America/Sao_Paulo`. */
  timezone: string;
  /** The five fields as they were written, for the schedules the presets cannot say. */
  cron: string;
}

/** The zone of the settings: what a new schedule starts with. */
export const localTimezone = (): string => currentDates().zone;

/** Every zone of the system, with `current` among them when the system does not list it. */
export function timezones(current?: string): string[] {
  const all = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);
  if (current) all.add(current);
  return [...all].sort((a, b) => a.localeCompare(b));
}

/** `America/Argentina/Buenos_Aires` → "Buenos Aires". The names of the system have no accents. */
export function timezoneCity(id: string): string {
  return id === 'America/Sao_Paulo' ? 'São Paulo' : (id.split('/').pop() ?? id).replace(/_/g, ' ');
}

const WEEKDAYS = [1, 2, 3, 4, 5];

const sortDays = (days: number[]) => [...new Set(days)].sort((a, b) => a - b);

const inRange = (text: string, max: number): number | null =>
  /^\d{1,2}$/.test(text) && Number(text) <= max ? Number(text) : null;

/** The preset that says the same as `cron`, or `cron` itself when none does. */
export function parseCron(cron: string, timezone: string): ScheduleSpec {
  const fields = cron.trim().split(/\s+/);
  const [m = '', h = '', dom = '', mon = '', dow = ''] = fields;
  const base = { hour: 9, minute: 0, days: WEEKDAYS, timezone, cron };
  const raw: ScheduleSpec = { ...base, preset: 'cron' };
  const minute = inRange(m, 59);
  if (fields.length !== 5 || minute === null || dom !== '*' || mon !== '*') return raw;
  if (h === '*') return dow === '*' ? { ...base, preset: 'hourly', minute, days: [] } : raw;
  const hour = inRange(h, 23);
  if (hour === null) return raw;
  if (dow === '*') return { ...base, preset: 'daily', hour, minute, days: [] };
  if (dow === '1-5') return { ...base, preset: 'weekdays', hour, minute };
  const days = dow.split(',').map((day) => inRange(day, 6));
  if (!days.every((day) => day !== null)) return raw;
  if (days.length === 1) return { ...base, preset: 'weekly', hour, minute, days };
  return { ...base, preset: 'custom', hour, minute, days: sortDays(days) };
}

export function toCron(spec: ScheduleSpec): string {
  const { minute, hour } = spec;
  switch (spec.preset) {
    case 'hourly':
      return `${minute} * * * *`;
    case 'daily':
      return `${minute} ${hour} * * *`;
    case 'weekdays':
      return `${minute} ${hour} * * 1-5`;
    case 'weekly':
      return `${minute} ${hour} * * ${spec.days[0] ?? 1}`;
    case 'custom':
      return `${minute} ${hour} * * ${sortDays(spec.days).join(',') || '*'}`;
    case 'cron':
      return spec.cron.trim();
  }
}

/** Days a preset fires on (all seven for hourly/daily). */
export function activeDays(spec: ScheduleSpec): number[] {
  if (spec.preset === 'hourly' || spec.preset === 'daily') return [0, 1, 2, 3, 4, 5, 6];
  if (spec.preset === 'weekdays') return WEEKDAYS;
  if (spec.preset === 'weekly') return spec.days.slice(0, 1);
  return sortDays(spec.days);
}

/** Half-hour choices for a time picker, in minutes since midnight, plus `current` if it falls between. */
export function timeSlots(current?: number): number[] {
  const slots = Array.from({ length: 48 }, (_, index) => index * 30);
  if (current !== undefined && !slots.includes(current)) slots.push(current);
  return slots.sort((a, b) => a - b);
}

/** A time of day on the clock that the person chose; it belongs to no day and to no zone. */
export function formatClock(hour: number, minute: number, dates: Dates): string {
  return dates.in('UTC').time(Date.UTC(2026, 0, 5, hour, minute));
}

/** Localized weekday name; 2026-01-04 was a Sunday. */
export function weekdayName(day: number, locale: string, width: 'long' | 'short' = 'long'): string {
  const names = createDates({ locale, timezone: 'UTC' });
  return names.words(Date.UTC(2026, 0, 4 + day), { weekday: width });
}

function dayList(days: number[], locale: string): string {
  const names = sortDays(days).map((day) => weekdayName(day, locale, 'short'));
  return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(names);
}

/**
 * Full sentence echoed under the schedule form, e.g.
 * "Runs on weekdays at 9:00 AM (São Paulo)".
 */
export function describeSchedule(spec: ScheduleSpec, t: TFunction, dates: Dates): string {
  const { locale } = dates;
  const time = formatClock(spec.hour, spec.minute, dates);
  const zone = timezoneCity(spec.timezone);
  switch (spec.preset) {
    case 'hourly':
      return t('automations:sentence.hourly', { minute: String(spec.minute).padStart(2, '0') });
    case 'daily':
      return t('automations:sentence.daily', { time, zone });
    case 'weekdays':
      return t('automations:sentence.weekdays', { time, zone });
    case 'weekly':
      return t('automations:sentence.weekly', {
        day: weekdayName(spec.days[0] ?? 1, locale),
        time,
        zone,
      });
    case 'custom':
      if (spec.days.length === 0) return t('automations:sentence.noDays');
      return t('automations:sentence.custom', { days: dayList(spec.days, locale), time, zone });
    case 'cron':
      return t('automations:sentence.cron', { cron: spec.cron, zone });
  }
}

/** Short trigger chip, e.g. "Weekdays 9:00 AM". */
export function scheduleChip(spec: ScheduleSpec, t: TFunction, dates: Dates): string {
  const { locale } = dates;
  const time = formatClock(spec.hour, spec.minute, dates);
  switch (spec.preset) {
    case 'hourly':
      return t('automations:chip.hourly', { minute: String(spec.minute).padStart(2, '0') });
    case 'daily':
      return t('automations:chip.daily', { time });
    case 'weekdays':
      return t('automations:chip.weekdays', { time });
    case 'weekly':
      return t('automations:chip.weekly', {
        day: weekdayName(spec.days[0] ?? 1, locale, 'short'),
        time,
      });
    case 'custom':
      return t('automations:chip.custom', {
        days: sortDays(spec.days)
          .map((day) => weekdayName(day, locale, 'short'))
          .join(', '),
        time,
      });
    case 'cron':
      return spec.cron;
  }
}
