import { describe, expect, it } from 'vitest';
import type { ArtifactContent } from '@/domain';
import { artifactAge, artifactTint, artifactTypeHues, trimForThumbnail } from './thumbnail';

describe('thumbnail look', () => {
  it('gives every type its own hue and a themed tint', () => {
    const hues = Object.values(artifactTypeHues);
    expect(new Set(hues).size).toBe(hues.length);
    expect(artifactTint('sheet')).toContain('var(--tint-soft)');
    expect(artifactTint('sheet')).toContain('var(--color-raised)');
  });
});

describe('trimForThumbnail', () => {
  it('keeps only the first page of a document and remembers the page count', () => {
    const content: ArtifactContent = {
      type: 'pdf',
      pages: [
        [
          { kind: 'h1', text: 'One' },
          { kind: 'list', items: ['a', 'b', 'c', 'd', 'e', 'f'] },
          ...Array.from({ length: 8 }, (_, i) => ({ kind: 'p' as const, text: `p${i}` })),
        ],
        [{ kind: 'p', text: 'Two' }],
        [{ kind: 'p', text: 'Three' }],
      ],
    };
    const { content: trimmed, pages } = trimForThumbnail(content);
    expect(pages).toBe(3);
    if (trimmed.type !== 'pdf') throw new Error('type changed');
    expect(trimmed.pages).toHaveLength(1);
    expect(trimmed.pages[0]).toHaveLength(6);
    const list = trimmed.pages[0]![1]!;
    expect(list.kind === 'list' && list.items).toEqual(['a', 'b', 'c', 'd']);
  });

  it('crops sheets to the visible corner and decks to the first slide', () => {
    const sheet = trimForThumbnail({
      type: 'sheet',
      sheets: [
        { name: 'A', rows: Array.from({ length: 40 }, () => Array.from({ length: 20 }, () => 1)) },
        { name: 'B', rows: [] },
      ],
    }).content;
    expect(sheet.type === 'sheet' && sheet.sheets).toHaveLength(1);
    expect(sheet.type === 'sheet' && sheet.sheets[0]!.rows.length).toBe(14);
    expect(sheet.type === 'sheet' && sheet.sheets[0]!.rows[0]!.length).toBe(6);

    const deck = trimForThumbnail({
      type: 'slides',
      slides: [
        { title: 'First', bullets: [] },
        { title: 'Second', bullets: [] },
      ],
    }).content;
    expect(deck.type === 'slides' && deck.slides.map((slide) => slide.title)).toEqual(['First']);
  });

  it('keeps the first lines of code and leaves images alone', () => {
    const code = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
    const trimmed = trimForThumbnail({ type: 'code', language: 'ts', code }).content;
    expect(trimmed.type === 'code' && trimmed.code.split('\n')).toHaveLength(18);
    const image: ArtifactContent = {
      type: 'image',
      width: 10,
      height: 10,
      transparent: false,
      hue: 1,
    };
    expect(trimForThumbnail(image).content).toBe(image);
  });
});

describe('artifactAge', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
  it('reads as now, minutes, hours, days, then a date', () => {
    expect(artifactAge(ago(20), now)).toEqual({ unit: 'now' });
    expect(artifactAge(ago(50 * 60), now)).toEqual({ unit: 'minutes', count: 50 });
    expect(artifactAge(ago(2 * 3600 + 59), now)).toEqual({ unit: 'hours', count: 2 });
    expect(artifactAge(ago(3 * 86_400), now)).toEqual({ unit: 'days', count: 3 });
    expect(artifactAge(ago(9 * 86_400), now)).toEqual({ unit: 'date' });
  });
});
