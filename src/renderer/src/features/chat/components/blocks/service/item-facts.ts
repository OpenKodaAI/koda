import type { ServiceItem, TaskPriority } from '@/domain';
import type { Dates } from '@/shared/lib/dates';

type Role = NonNullable<ServiceItem['people']>[number]['role'];

/** The names of the people with one of these roles, in the order of the service. */
export function namesOf(item: ServiceItem, ...roles: Role[]): string[] {
  return (item.people ?? []).filter(({ role }) => roles.includes(role)).map(({ name }) => name);
}

/** The text of an item, unless it only says the title again. */
export function textOf(item: ServiceItem): string | undefined {
  const text = item.text?.trim();
  return text && text !== item.title.trim() ? text : undefined;
}

/** 7 characters of a commit hash; a name that is no hash stays whole. */
export const shortCommit = (commit: string) =>
  /^[0-9a-f]{8,64}$/i.test(commit) ? commit.slice(0, 7) : commit;

/** A day without a time comes as midnight in UTC, and is the same day in every zone. */
const isDay = (at: string) => /T00:00:00(\.0+)?Z$/.test(at);

/** The short form of a due date. */
export function dueDay(at: string, dates: Dates, now: number): string {
  return (isDay(at) ? dates.in('UTC') : dates).day(at, { now });
}

const priorities: Record<string, TaskPriority> = {
  urgent: 'urgent',
  highest: 'urgent',
  critical: 'urgent',
  blocker: 'urgent',
  p0: 'urgent',
  high: 'high',
  p1: 'high',
  medium: 'medium',
  normal: 'medium',
  p2: 'medium',
  low: 'low',
  lowest: 'low',
  p3: 'low',
  p4: 'low',
};

/** The drawing for a priority in the words of a service; undefined for words we do not know. */
export const priorityOf = (label: string): TaskPriority | undefined =>
  Object.hasOwn(priorities, label.toLowerCase()) ? priorities[label.toLowerCase()] : undefined;

/** An amount in its own currency: 49 EUR → "€49.00", "49,00 €". */
export function formatPrice(
  { value, currency }: NonNullable<ServiceItem['amount']>,
  locale: string,
) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value);
}

/** A large count as people say it: 1_240_000 → "1.2M", "1,2 mi". */
export const formatCount = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/** When an event is, in the zone and the clock of the person. */
export function eventTime(item: ServiceItem, dates: Dates, now: number, allDay: string) {
  const { at, until } = item;
  if (!at) return undefined;
  const shown = item.allDay ? dates.in('UTC') : dates;
  const day = shown.day(at, { now, weekday: 'short' });
  const sameDay = !until || shown.dayKey(until) === shown.dayKey(at);
  if (item.allDay)
    return {
      day: sameDay ? day : `${day} – ${shown.day(until, { now, weekday: 'short' })}`,
      time: allDay,
    };
  const end = until
    ? sameDay
      ? shown.time(until)
      : shown.day(until, { now, time: true })
    : undefined;
  return { day, time: end ? `${shown.time(at)} – ${end}` : shown.time(at) };
}

/** What names an item among the others of its card. */
export const itemKey = (item: ServiceItem, index: number) =>
  `${item.kind}:${item.ref ?? `#${index}`}`;
