import type { CoreInboxItem } from '@/services';
import { toBellRows } from './bell';

const item = (id: string, at: string, extra: Partial<CoreInboxItem> = {}): CoreInboxItem =>
  ({
    id: `inb_${id}`,
    kind: 'finished',
    title: { raw: `Title ${id}` },
    body: null,
    href: '/inbox',
    count: 1,
    at,
    read: false,
    ...extra,
  }) as CoreInboxItem;

const map = {
  translate: (ref: { key: string }) => `T(${ref.key})`,
  agentId: (id: string) => `slug:${id}`,
  route: (href: string) => `r:${href}`,
};

describe('toBellRows', () => {
  it('maps the Core items, newest first, with empty text for a missing body', () => {
    const rows = toBellRows(
      [
        item('a', '2026-12-10T10:00:00.000Z'),
        item('b', '2026-12-11T10:00:00.000Z', {
          title: { key: 'inbox.finished', params: {} },
          body: { raw: 'Done' },
          agentId: 'agt_1',
        } as Partial<CoreInboxItem>),
      ],
      map,
    );
    expect(rows.map((row) => row.id)).toEqual(['inb_b', 'inb_a']);
    expect(rows[0]).toMatchObject({
      title: 'T(inbox.finished)',
      body: 'Done',
      href: 'r:/inbox',
      agentId: 'slug:agt_1',
    });
    expect(rows[1]).toMatchObject({ title: 'Title a', body: '', read: false });
    expect(rows[1]).not.toHaveProperty('agentId');
  });
});
