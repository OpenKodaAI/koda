import { expect, it } from 'vitest';
import { assertSchedule, nextOccurrence, occurrences, occurrencesUntil, parseCron } from './cron';
import { zoneOf } from './zone';

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const between = (cron: string, tz: string, from: string, to: string) =>
  occurrencesUntil(cron, tz, { after: at(from) - 1, until: at(to) }).map((o) => [
    iso(o.at),
    o.local,
  ]);

it('L18 AC 5: a time the clock skips fires at the first instant after the gap', () => {
  // 2026-03-08: New York goes from 02:00 EST to 03:00 EDT at 07:00Z.
  expect(
    between('30 2 * * *', 'America/New_York', '2026-03-07T00:00Z', '2026-03-09T12:00Z'),
  ).toEqual([
    ['2026-03-07T07:30', '2026-03-07T02:30'],
    ['2026-03-08T07:00', '2026-03-08T02:30'],
    ['2026-03-09T06:30', '2026-03-09T02:30'],
  ]);
  expect(zoneOf('America/New_York').wall(at('2026-03-08T07:00Z'))).toBe(at('2026-03-08T03:00Z'));
});

it('L18 AC 5: a repeated time fires at its first showing only', () => {
  // 2026-11-01: 01:30 shows at 05:30Z and again at 06:30Z.
  const run = ['30 1 * * *', 'America/New_York', '2026-11-01T00:00Z', '2026-11-02T00:00Z'] as const;
  expect(between(...run)).toEqual([['2026-11-01T05:30', '2026-11-01T01:30']]);
  // Asked between the two, the next one is tomorrow's.
  expect(nextOccurrence('30 1 * * *', 'America/New_York', at('2026-11-01T06:00Z'))?.local).toBe(
    '2026-11-02T01:30',
  );
});

it('L18 AC 5: every hour means every elapsed hour, also in a repeated one', () => {
  const zone = 'America/New_York';
  expect(between('15 * * * *', zone, '2026-11-01T04:30Z', '2026-11-01T07:30Z')).toEqual([
    ['2026-11-01T05:15', null],
    ['2026-11-01T06:15', null],
    ['2026-11-01T07:15', null],
  ]);
  expect(between('15 * * * *', zone, '2026-03-08T06:00Z', '2026-03-08T08:00Z')).toHaveLength(2);
});

it('L18 §5.3: two times inside one gap fire once, and a missing date fires after it', () => {
  expect(
    between('0,30 2,3 * * *', 'America/New_York', '2026-03-08T00:00Z', '2026-03-08T12:00Z'),
  ).toEqual([
    ['2026-03-08T07:00', '2026-03-08T02:00'],
    ['2026-03-08T07:30', '2026-03-08T03:30'],
  ]);
  // Samoa had no 30 December 2011.
  expect(between('0 9 30 12 *', 'Pacific/Apia', '2011-12-29T00:00Z', '2012-01-05T00:00Z')).toEqual([
    ['2011-12-30T10:00', '2011-12-30T09:00'],
  ]);
});

/** Zones that change by an hour, by half an hour, at midnight, in the south, and not at all. */
const ZONES = [
  'America/New_York',
  'Europe/Lisbon',
  'Australia/Lord_Howe',
  'America/Havana',
  'Africa/Casablanca',
  'Asia/Beirut',
  'America/Santiago',
  'Asia/Kathmandu',
  'America/Sao_Paulo',
  'UTC',
];

it.each(ZONES)('L18 AC 5: a year in %s has every nominal time once', (tz) => {
  const zone = zoneOf(tz);
  const year = { after: at('2026-01-01T12:00Z'), until: at('2026-12-31T12:00Z') };
  for (const cron of ['0 0 * * *', '30 0 * * *', '30 1 * * *', '30 2 * * *', '15 3 * * *']) {
    const found = occurrencesUntil(cron, tz, year);
    const locals = found.map((o) => o.local ?? '');
    expect(new Set(locals).size).toBe(found.length);
    expect(found.length).toBeGreaterThanOrEqual(363);
    const [minute, hour] = cron.split(' ').map(Number);
    for (const [i, { at: instant, local }] of found.entries()) {
      const nominal = at(`${local}Z`);
      expect(new Date(nominal).getUTCHours() * 60 + new Date(nominal).getUTCMinutes()).toBe(
        (hour ?? 0) * 60 + (minute ?? 0),
      );
      const shown = zone.wall(instant);
      if (shown !== nominal) {
        // In a gap: later than written, by no more than the gap, and nothing earlier shows it.
        expect(shown).toBeGreaterThan(nominal);
        expect(shown - nominal).toBeLessThanOrEqual(HOUR);
        expect(zone.wall(instant - 1000)).toBeLessThan(nominal);
      }
      for (const back of [30 * MINUTE, HOUR]) expect(zone.wall(instant - back)).not.toBe(nominal);
      const previous = found[i - 1];
      if (previous) expect(nominal - at(`${previous.local}Z`)).toBe(DAY);
    }
  }
});

it.each(ZONES)('L18 AC 5: an hourly schedule in %s never skips or repeats an instant', (tz) => {
  const zone = zoneOf(tz);
  const span = { after: at('2026-01-01T00:00Z'), until: at('2026-12-31T00:00Z') };
  const found = occurrencesUntil('0 * * * *', tz, span);
  for (const [i, { at: instant }] of found.entries()) {
    expect(new Date(zone.wall(instant)).getUTCMinutes()).toBe(0);
    const previous = found[i - 1];
    // Half-hour changes move the full hour by 30 minutes; every other change keeps it.
    if (previous) expect([30, 60, 90]).toContain((instant - previous.at) / MINUTE);
  }
});

it('L18 §5.1: fields take lists, ranges and steps', () => {
  expect(parseCron('0-30/10,45 9 * * *').minutes).toEqual([0, 10, 20, 30, 45]);
  expect(parseCron('5/15 * * * *').minutes).toEqual([5, 20, 35, 50]);
  expect(parseCron('*/5 * * * *').everyHour).toBe(true);
  // Either day field counts when both are given; Sunday is 0 and 7.
  const locals = [
    ...occurrencesUntil('0 9 13 * 7', 'UTC', {
      after: at('2026-02-01T10:00Z'),
      until: at('2026-02-16T00:00Z'),
    }),
  ].map((o) => o.local?.slice(5, 10));
  expect(locals).toEqual(['02-08', '02-13', '02-15']);
  expect(nextOccurrence('0 0 29 2 *', 'UTC', at('2097-01-01T00:00Z'))?.local).toBe(
    '2104-02-29T00:00',
  );
});

it.each([
  ['* * * * *', 'interval'],
  ['0-4 9 * * *', 'interval'],
  ['0,58 0,23 * * *', 'interval'],
  ['*/3 9 * * *', 'interval'],
  ['0 9 * *', 'fields'],
  ['0 0 9 * * *', 'fields'],
  ['60 9 * * *', 'minute'],
  ['0 24 * * *', 'hour'],
  ['0 9 0 * *', 'day'],
  ['0 9 30 2 *', 'day'],
  ['0 9 * 13 *', 'month'],
  ['0 9 * * 8', 'weekday'],
  ['0 9-7 * * *', 'hour'],
  ['*/0 9 * * *', 'minute'],
  ['0 9 * * MON', 'weekday'],
  ['@daily x x x x', 'minute'],
])('L18 §5.1: refuses %s', (cron, field) => {
  expect(() => assertSchedule(cron, 'UTC', 0)).toThrow(
    expect.objectContaining({ code: 'automation.invalid_cron' }),
  );
  try {
    assertSchedule(cron, 'UTC', 0);
  } catch (error) {
    expect((error as { messageRef: { params: unknown } }).messageRef.params).toMatchObject({
      field,
    });
  }
});

it.each(['Mars/Olympus', '+03:00', '', 'america'])('L18 §5.1: refuses the zone "%s"', (tz) => {
  expect(() => assertSchedule('0 9 * * *', tz, 0)).toThrow(
    expect.objectContaining({ code: 'automation.invalid_tz' }),
  );
});

it('L18 §5.1: a schedule every five minutes is lazy', () => {
  const found = occurrences(parseCron('*/5 * * * *'), 'Asia/Kathmandu', at('2026-01-01T00:02Z'));
  expect(iso(found.next().value?.at ?? 0)).toBe('2026-01-01T00:05');
});
