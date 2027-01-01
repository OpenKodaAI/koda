import { describe, expect, it } from 'vitest';
import { savedAgo } from './saved-ago';

const now = new Date('2026-12-10T12:00:00Z');
const before = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();

describe('savedAgo', () => {
  it('is null under a minute', () => {
    expect(savedAgo(before(20), now, 'en')).toBeNull();
  });
  it('picks the largest whole unit', () => {
    expect(savedAgo(before(5 * 60), now, 'en')).toBe('5 minutes ago');
    expect(savedAgo(before(86_400 + 60), now, 'en')).toBe('yesterday');
    expect(savedAgo(before(3 * 86_400 + 7_200), now, 'en')).toBe('3 days ago');
    expect(savedAgo(before(12 * 86_400), now, 'en')).toBe('last week');
    expect(savedAgo(before(3 * 86_400), now, 'pt-BR')).toBe('há 3 dias');
  });
});
