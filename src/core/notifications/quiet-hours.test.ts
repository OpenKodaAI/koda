import { describe, expect, it } from 'vitest';
import { isQuiet } from './quiet-hours';

const night = { enabled: true, from: '22:00', to: '08:00' };
const quiet = (iso: string, zone = 'UTC', hours = night) => isQuiet(hours, Date.parse(iso), zone);

describe('do not disturb', () => {
  it('L25 AC 12: a window that crosses midnight is quiet at 23:30 and 07:59 and over at 08:00', () => {
    expect(quiet('2026-03-10T21:59:59Z')).toBe(false);
    expect(quiet('2026-03-10T22:00:00Z')).toBe(true);
    expect(quiet('2026-03-10T23:30:00Z')).toBe(true);
    expect(quiet('2026-03-11T00:00:00Z')).toBe(true);
    expect(quiet('2026-03-11T07:59:59Z')).toBe(true);
    expect(quiet('2026-03-11T08:00:00Z')).toBe(false);
  });

  it('L25 AC 12: the window follows the zone, not the machine', () => {
    expect(quiet('2026-06-10T01:00:00Z', 'America/Sao_Paulo')).toBe(true);
    expect(quiet('2026-06-10T00:59:59Z', 'America/Sao_Paulo')).toBe(false);
    expect(quiet('2026-06-10T10:59:59Z', 'America/Sao_Paulo')).toBe(true);
    expect(quiet('2026-06-10T11:00:00Z', 'America/Sao_Paulo')).toBe(false);
  });

  it('L25 AC 12: the night the clock goes forward ends at 08:00 local, an hour earlier', () => {
    // New York, 8 March 2026: 02:00 becomes 03:00.
    expect(quiet('2026-03-08T11:59:59Z', 'America/New_York')).toBe(true);
    expect(quiet('2026-03-08T12:00:00Z', 'America/New_York')).toBe(false);
    // An end inside the hour that does not exist is over right after it.
    const early = { ...night, to: '02:00' };
    expect(quiet('2026-03-08T06:59:59Z', 'America/New_York', early)).toBe(true);
    expect(quiet('2026-03-08T07:00:00Z', 'America/New_York', early)).toBe(false);
  });

  it('L25 AC 12: the night the clock goes back stays quiet through both 01:30s', () => {
    // New York, 1 November 2026: 02:00 becomes 01:00.
    const early = { ...night, to: '02:00' };
    expect(quiet('2026-11-01T05:30:00Z', 'America/New_York', early)).toBe(true);
    expect(quiet('2026-11-01T06:30:00Z', 'America/New_York', early)).toBe(true);
    expect(quiet('2026-11-01T07:00:00Z', 'America/New_York', early)).toBe(false);
    expect(quiet('2026-11-01T12:59:59Z', 'America/New_York')).toBe(true);
    expect(quiet('2026-11-01T13:00:00Z', 'America/New_York')).toBe(false);
  });

  it('reads a window inside one day, the whole day, and off', () => {
    const lunch = { enabled: true, from: '12:00', to: '13:00' };
    expect(quiet('2026-03-10T12:30:00Z', 'UTC', lunch)).toBe(true);
    expect(quiet('2026-03-10T13:00:00Z', 'UTC', lunch)).toBe(false);
    expect(quiet('2026-03-10T15:00:00Z', 'UTC', { ...lunch, to: '12:00' })).toBe(true);
    expect(quiet('2026-03-10T23:30:00Z', 'UTC', { ...night, enabled: false })).toBe(false);
  });
});
