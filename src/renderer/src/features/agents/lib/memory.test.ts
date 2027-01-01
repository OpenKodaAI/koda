import { describe, expect, it } from 'vitest';
import type { MemoryEntry } from '@/domain';
import { countByKind, filterMemory } from './memory';

const entry = (id: string, patch: Partial<MemoryEntry>): MemoryEntry => ({
  id,
  title: id,
  content: '',
  kind: 'fact',
  source: 'agent',
  updatedAt: '2026-12-01T10:00:00.000Z',
  ...patch,
});

const entries = [
  entry('a', {
    title: 'Staging URL',
    content: 'staging.acme.dev',
    updatedAt: '2026-12-01T10:00:00Z',
  }),
  entry('b', { title: 'Short answers', kind: 'preference', updatedAt: '2026-12-05T10:00:00Z' }),
  entry('c', {
    title: 'Launch Friday',
    kind: 'project',
    pinned: true,
    updatedAt: '2026-11-01T10:00:00Z',
  }),
  entry('d', {
    title: 'No main pushes',
    kind: 'feedback',
    content: 'Open a PR to ACME',
    updatedAt: '2026-12-08T10:00:00Z',
  }),
];

describe('filterMemory', () => {
  it('puts pinned first, then newest', () => {
    expect(filterMemory(entries, { query: '', kind: 'all' }).map((e) => e.id)).toEqual([
      'c',
      'd',
      'b',
      'a',
    ]);
  });
  it('filters by kind', () => {
    expect(filterMemory(entries, { query: '', kind: 'preference' }).map((e) => e.id)).toEqual([
      'b',
    ]);
  });
  it('matches title and content case-insensitively', () => {
    expect(filterMemory(entries, { query: 'acme', kind: 'all' }).map((e) => e.id)).toEqual([
      'd',
      'a',
    ]);
    expect(filterMemory(entries, { query: '  LAUNCH ', kind: 'all' }).map((e) => e.id)).toEqual([
      'c',
    ]);
  });
  it('combines query and kind', () => {
    expect(filterMemory(entries, { query: 'acme', kind: 'fact' }).map((e) => e.id)).toEqual(['a']);
    expect(filterMemory(entries, { query: 'zzz', kind: 'all' })).toEqual([]);
  });
});

describe('countByKind', () => {
  it('counts each kind and the total', () => {
    expect(countByKind(entries)).toEqual({
      all: 4,
      fact: 1,
      preference: 1,
      project: 1,
      feedback: 1,
    });
  });
});
