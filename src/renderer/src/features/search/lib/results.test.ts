import { Zap } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { searchItems, type SearchItem } from './results';
import type { GroupId } from './scope';

const item = (id: string, group: GroupId, title: string, extra: Partial<SearchItem> = {}) =>
  ({ id, group, title, leading: { kind: 'icon', icon: Zap }, ...extra }) as SearchItem;

const items: SearchItem[] = [
  item('c1', 'commands', 'New chat'),
  item('a1', 'agents', 'Nova', { subtitle: 'Team lead' }),
  item('a2', 'agents', 'Rune', { subtitle: 'Builder' }),
  item('x1', 'conversations', '#launch', { channel: true }),
  item('x2', 'conversations', 'Nova DM'),
  ...Array.from({ length: 8 }, (_, i) => item(`t${i}`, 'tasks', `Task number ${i}`)),
];

describe('searchItems', () => {
  it('returns nothing for an empty query without scope', () => {
    expect(searchItems(items, '  ')).toEqual([]);
  });

  it('groups in the fixed palette order', () => {
    const groups = searchItems(items, 'n');
    expect(groups.map((group) => group.id)).toEqual([
      'agents',
      'conversations',
      'tasks',
      'commands',
    ]);
  });

  it('caps each group at the limit and reports the total', () => {
    const [tasks] = searchItems(items, 'task');
    expect(tasks?.items).toHaveLength(5);
    expect(tasks?.total).toBe(8);
  });

  it('shows every match inside a scope', () => {
    const groups = searchItems(items, 'task', { scope: 'tasks' });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.items).toHaveLength(8);
  });

  it('lists the whole group for a scope with an empty query', () => {
    const groups = searchItems(items, '', { scope: 'agents' });
    expect(groups[0]?.items.map((entry) => entry.item.id)).toEqual(['a1', 'a2']);
  });

  it('limits the channels scope to channel conversations', () => {
    const groups = searchItems(items, '', { scope: 'channels' });
    expect(groups[0]?.items.map((entry) => entry.item.id)).toEqual(['x1']);
  });

  it('matches subtitles without highlighting the title', () => {
    const [agents] = searchItems(items, 'builder');
    expect(agents?.items[0]?.item.id).toBe('a2');
    expect(agents?.items[0]?.ranges).toEqual([]);
  });

  it('sorts by score inside a group', () => {
    const [conversations] = searchItems(items, 'nova', { scope: 'conversations' });
    expect(conversations?.items[0]?.item.id).toBe('x2');
  });
});

describe('rankItem quality', () => {
  it('drops scattered title matches but keeps word-start ones', () => {
    const scattered = item('s', 'tasks', 'Bring the mixed checks back');
    expect(searchItems([scattered], 'rk')).toEqual([]);
    expect(searchItems([scattered], 'mc')).toHaveLength(1);
  });
});
