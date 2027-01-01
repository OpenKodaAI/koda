import { createDates } from '@/shared/lib/dates';
import { linkHost, linkMeta } from './link-meta';

describe('linkMeta', () => {
  it('joins site, author, date and video length', () => {
    expect(
      linkMeta(
        {
          url: 'https://example.com/a',
          site: 'Example',
          title: 'A',
          author: 'Ana Lima',
          publishedAt: '2026-12-07T10:00:00Z',
          video: { durationSeconds: 225 },
        },
        createDates({ locale: 'en' }),
      ),
    ).toBe('Example · Ana Lima · Dec 7 · 3:45');
  });

  it('is just the site when nothing else is known', () => {
    expect(
      linkMeta({ url: 'https://x.dev', site: 'x.dev', title: 'X' }, createDates({ locale: 'en' })),
    ).toBe('x.dev');
  });
});

describe('linkHost', () => {
  it('drops www and keeps the host', () => {
    expect(linkHost('https://www.figma.com/pricing')).toBe('figma.com');
    expect(linkHost('not a url')).toBe('not a url');
  });
});
