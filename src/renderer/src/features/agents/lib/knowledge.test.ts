import { describe, expect, it } from 'vitest';
import { fileItem, linkItem, normalizeUrl, knowledgeSources } from './knowledge';

const now = '2026-12-10T00:00:00Z';

describe('knowledge items', () => {
  it('normalizes links', () => {
    expect(normalizeUrl('  ')).toBeNull();
    expect(normalizeUrl('docs.acme.dev')).toBe('https://docs.acme.dev');
    expect(normalizeUrl('http://acme.dev/x')).toBe('http://acme.dev/x');
  });

  it('stages files without pretending that ingestion has made progress', () => {
    const file = fileItem({ name: 'brief.pdf', size: 2048 }, now);
    const link = linkItem('https://acme.dev/guide', now);
    expect(file).toMatchObject({ kind: 'file', sizeBytes: 2048, status: 'indexing' });
    expect(link).toMatchObject({ kind: 'link', name: 'acme.dev/guide', status: 'indexing' });
    expect(file.id).not.toBe(link.id);
    expect(file.progress).toBeUndefined();
    expect(link.progress).toBeUndefined();
    expect(knowledgeSources).toEqual(expect.arrayContaining(['github', 'gitlab', 'bitbucket']));
  });
});
