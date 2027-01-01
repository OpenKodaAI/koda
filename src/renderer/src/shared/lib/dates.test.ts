import { describe, expect, it } from 'vitest';
import { createDates, zoneOfThisComputer } from './dates';

/** Newer ICU puts a narrow no-break space between the time and AM or PM. */
const plain = (text: string) => text.replace(/\u202f/g, ' ');

/** A moment that is another day in each of the zones below. */
const AT = '2026-12-24T23:30:00.000Z';
const NOW = '2026-12-31T12:00:00.000Z';
const TOKYO = 'Asia/Tokyo';

describe('dates', () => {
  it('L26 §5.5: writes a date and a time the way the language does until the person chooses', () => {
    const en = createDates({ locale: 'en', timezone: 'UTC' });
    expect(plain(en.time(AT))).toBe('11:30 PM');
    expect(plain(en.exactTime(AT))).toBe('11:30:00 PM');
    expect(en.date(AT)).toBe('Dec 24, 2026');
    expect(plain(en.dateTime(AT))).toBe('Dec 24, 2026, 11:30 PM');
    expect(en.day(AT)).toBe('Dec 24');
    expect(en.day(AT, { weekday: 'short' })).toBe('Thu, Dec 24');
    const pt = createDates({ locale: 'pt-BR', timezone: 'UTC' });
    expect(pt.time(AT)).toBe('23:30');
    expect(pt.dateTime(AT)).toBe('24 de dez. de 2026, 23:30');
    expect(pt.time('2026-12-24T09:05:00Z')).toBe('09:05');
  });

  it.each([
    ['dmy', '24/12/2026', '24/12', 'Thu, 24/12, 23:30'],
    ['mdy', '12/24/2026', '12/24', 'Thu, 12/24, 23:30'],
    ['ymd', '2026-12-24', '12-24', 'Thu, 12-24, 23:30'],
  ] as const)('L26 §5.5: the order %s', (dateFormat, date, day, full) => {
    const dates = createDates({ locale: 'en', timezone: 'UTC', dateFormat, timeFormat: '24h' });
    expect(dates.date(AT)).toBe(date);
    expect(dates.dateTime(AT)).toBe(`${date}, 23:30`);
    expect(dates.day(AT, { now: NOW })).toBe(day);
    expect(dates.day(AT, { now: '2027-01-01T00:00:00Z' })).toBe(date);
    expect(dates.day(AT, { weekday: 'short', time: true })).toBe(full);
    expect(dates.relative(AT, NOW)).toBe('7d');
    expect(dates.relative(AT, '2027-01-02T00:00:00Z')).toBe(date);
  });

  it('L26 §5.5: the clock of the person, whatever the language', () => {
    const pt = createDates({ locale: 'pt-BR', timezone: 'UTC', timeFormat: '12h' });
    expect(plain(pt.time(AT))).toBe('11:30 PM');
    expect(plain(pt.dateTime(AT))).toBe('24 de dez. de 2026, 11:30 PM');
    const en = createDates({ locale: 'en', timezone: 'UTC', timeFormat: '24h' });
    expect(en.time('2026-12-24T00:05:00Z')).toBe('00:05');
    expect(en.hour('2026-12-24T06:00:00Z')).toBe('06');
  });

  it('L26 §5.5: the zone of the person decides the day, today and the year', () => {
    const tokyo = createDates({ locale: 'en', timezone: TOKYO });
    expect(tokyo.zone).toBe(TOKYO);
    expect(plain(tokyo.time(AT))).toBe('8:30 AM');
    expect(tokyo.day(AT)).toBe('Dec 25');
    expect(tokyo.dayKey(AT)).toBe('2026-12-25');
    expect(plain(tokyo.moment(AT, '2026-12-25T14:59:00Z'))).toBe('8:30 AM');
    expect(plain(tokyo.moment(AT, '2026-12-25T15:01:00Z'))).toBe('Dec 25, 8:30 AM');
    expect(tokyo.day(AT, { now: '2026-12-31T15:00:00Z' })).toBe('Dec 25, 2026');
    expect(tokyo.in('UTC').day(AT)).toBe('Dec 24');
    expect(tokyo.dayKey('soon')).toBeUndefined();
  });

  it('takes the zone of this computer for a name that the system does not know', () => {
    const dates = createDates({ locale: 'en', timezone: 'Mars/Olympus' });
    expect(dates.zone).toBe(zoneOfThisComputer());
    expect(dates.time(AT)).toBe(createDates({ locale: 'en' }).time(AT));
  });

  it('finds the moment of a wall time, also across a clock change', () => {
    const lisbon = createDates({ locale: 'en', timezone: 'Europe/Lisbon' });
    expect(lisbon.momentOf('2026-03-28', '09:00').toISOString()).toBe('2026-03-28T09:00:00.000Z');
    expect(lisbon.momentOf('2026-03-29', '09:00').toISOString()).toBe('2026-03-29T08:00:00.000Z');
    expect(createDates({ locale: 'en', timezone: TOKYO }).momentOf('2026-12-25', '09:00')).toEqual(
      new Date('2026-12-25T00:00:00.000Z'),
    );
  });

  it('relative: compacts recent times', () => {
    const now = '2026-12-10T12:00:00Z';
    const en = createDates({ locale: 'en' });
    expect(en.relative('2026-12-10T11:59:50Z', now)).toBe('now');
    expect(en.relative('2026-12-10T11:54:00Z', now)).toBe('6m');
    expect(en.relative('2026-12-10T09:00:00Z', now)).toBe('3h');
    expect(en.relative('2026-12-08T12:00:00Z', now)).toBe('2d');
    const pt = createDates({ locale: 'pt-BR' });
    expect(pt.relative('2026-12-10T11:59:50Z', now)).toBe('agora');
    expect(pt.relative('2026-12-10T11:54:00Z', now)).toBe('há 6 min');
    expect(pt.relative('2026-12-09T21:00:00Z', now)).toBe('há 15 h');
    expect(pt.relative('2026-12-08T12:00:00Z', now)).toBe('há 2 d');
  });

  it('timeOrDay: the time of today, a short day of this year and the year before', () => {
    const en = createDates({ locale: 'en', timezone: 'UTC' });
    const now = '2026-12-10T15:00:00Z';
    expect(plain(en.timeOrDay('2026-12-10T09:05:00Z', now))).toBe('9:05 AM');
    expect(en.timeOrDay('2026-12-08T00:00:00Z', now)).toBe('Dec 8');
    expect(en.timeOrDay('2025-12-08T00:00:00Z', now)).toBe('Dec 8, 2025');
    expect(createDates({ locale: 'en', timezone: TOKYO }).hourOf(AT)).toBe(8);
  });

  it('moment: the time of today, and the day with it for any other', () => {
    const now = '2026-07-20T12:00:00Z';
    const en = createDates({ locale: 'en', timezone: 'UTC' });
    expect(plain(en.moment('2026-07-20T00:05:00Z', now))).toBe('12:05 AM');
    expect(plain(en.moment('2026-07-19T23:55:00Z', now))).toBe('Jul 19, 11:55 PM');
    expect(plain(en.moment('2025-12-31T09:12:00Z', now))).toBe('Dec 31, 2025, 9:12 AM');
    const pt = createDates({ locale: 'pt-BR', timezone: 'UTC' });
    expect(pt.moment('2026-07-17T14:12:00Z', now)).toBe('17 de jul., 14:12');
  });
});
