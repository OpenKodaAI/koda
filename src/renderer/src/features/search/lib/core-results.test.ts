import { describe, expect, it } from 'vitest';
import type { SearchGroup } from '@/domain';
import { coreResultGroups, mergeCoreGroups, scopeUsesCore } from './core-results';
import type { ResultGroup, SearchItem } from './results';
import { GROUPS } from './scope';

const AGT = 'agt_01JM0CK0000000000000000NVA';
const CNV = 'cnv_01JM0CK0000000000000000LCH';

const core: SearchGroup[] = [
  {
    id: 'agents',
    total: 1,
    items: [
      {
        id: AGT,
        kind: 'agent',
        entityId: AGT,
        title: 'Nova',
        ranges: [[0, 2]],
        href: `/agents/${AGT}`,
        score: 9,
      },
    ],
  },
  {
    id: 'conversations',
    total: 7,
    items: [
      {
        id: CNV,
        kind: 'conversation',
        entityId: CNV,
        title: '#launch',
        ranges: [[1, 3]],
        href: `/chat/${CNV}`,
        score: 4,
      },
    ],
  },
];

const local: SearchItem = {
  id: 'agent:nova',
  group: 'agents',
  title: 'Nova',
  subtitle: 'Research',
  leading: { kind: 'status', status: 'idle' },
  href: '/agents/nova',
};

const context = {
  local: new Map([[local.id, local]]),
  agents: new Map(),
  entityId: (id: string) => (id === AGT ? 'nova' : id === CNV ? 'launch' : id),
  route: (href: string) => href.replace(AGT, 'nova').replace(CNV, 'launch'),
};

describe('search store reads search.query (L30 §5.9 row 20)', () => {
  it('maps Core hits to palette rows, reusing the local row and routing by the window id', () => {
    const groups = coreResultGroups(core, context);
    expect(groups.map((group) => group.id)).toEqual(['agents', 'conversations']);
    const [agent] = groups[0]?.items ?? [];
    expect(agent?.item.subtitle).toBe('Research');
    expect(agent?.item.href).toBe('/agents/nova');
    expect(agent?.ranges).toEqual([[0, 2]]);
    const [conversation] = groups[1]?.items ?? [];
    expect(conversation?.item.channel).toBe(true);
    expect(conversation?.item.href).toBe('/chat/launch');
    expect(groups[1]?.total).toBe(7);
  });

  it('L25 §5.1: keeps same-number pulls in different projects and drops stale local hits', () => {
    const a = 'rep_01JM0CK0000000000000000NVA',
      b = 'rep_01JM0CK0000000000000000KCH';
    const group: SearchGroup = {
      id: 'projects',
      total: 4,
      items: [
        {
          id: a,
          kind: 'repo',
          entityId: a,
          title: 'team/site',
          href: '/code/' + a,
          ranges: [],
          score: 4,
        },
        ...[a, b, 'rep_01JM0CK0000000000000000LCH'].map((repo) => ({
          id: repo + '#42',
          kind: 'pull' as const,
          entityId: repo + '#42',
          title: 'Review',
          href: '/code/' + repo + '/pulls/42',
          ranges: [],
          score: 3,
        })),
      ],
    };
    expect(scopeUsesCore('projects')).toBe(true);
    const entities = {
      ...context,
      entityId: (id: string) => (id === a ? 'site' : id),
      route: (href: string) => href.replace(a, 'site'),
    };
    const [result] = coreResultGroups([group], entities);
    expect(result?.items.map((row) => [row.item.id, row.item.href])).toEqual([
      ['repo:site', '/code/site'],
      ['pr:site:42', '/code/site/pulls/42'],
      ['pr:' + b + ':42', '/code/' + b + '/pulls/42'],
    ]);
    if (!result) throw new Error('Missing projects');
    expect(mergeCoreGroups([result], [], GROUPS)).toEqual([]);
  });

  it('replaces only the Core groups and keeps the palette order', () => {
    const settings: ResultGroup = { id: 'settings', items: [], total: 0 };
    const stale: ResultGroup = { id: 'agents', items: [], total: 3 };
    const merged = mergeCoreGroups([settings, stale], coreResultGroups(core, context), GROUPS);
    expect(merged.map((group) => group.id)).toEqual(['agents', 'conversations', 'settings']);
    expect(merged[0]?.total).toBe(1);
    expect(mergeCoreGroups([stale], undefined, GROUPS)).toEqual([stale]);
  });

  it('asks the Core only for scopes it indexes', () => {
    expect(scopeUsesCore(null)).toBe(true);
    expect(scopeUsesCore('agents')).toBe(true);
    expect(scopeUsesCore('settings')).toBe(false);
  });
});

it('L25 §3.1: maps artifact hits, preserves the viewer route and keeps title and snippet offsets separate', () => {
  const id = 'art_01JM0CK0000000000000000NVA';
  const data: SearchGroup = {
    id: 'artifacts',
    total: 1,
    items: [
      {
        id: 'artifact:' + id,
        kind: 'artifact',
        entityId: id,
        title: 'Overview',
        ranges: [[1, 4]],
        snippet: '📎 useful text',
        snippetRanges: [[3, 9]],
        score: 3,
        href: '/agents/' + AGT + '?artifact=' + id,
      },
    ],
  };
  const groups = coreResultGroups([data], context);
  expect(groups[0]?.items[0]).toMatchObject({
    item: {
      group: 'artifacts',
      id: 'artifact:' + id,
      href: '/agents/nova?section=artifacts&artifact=' + id,
      subtitle: '📎 useful text',
      subtitleRanges: [[3, 9]],
    },
    ranges: [[1, 4]],
  });
  expect(GROUPS).toContain('artifacts');
});
it('L25 §3.1: prefers the message excerpt over a local subtitle and preserves the message anchor', () => {
  const msg = 'msg_01JM0CK0000000000000000NVA';
  const group = core[1]!;
  const data: SearchGroup = {
    ...group,
    items: [
      {
        ...group.items[0]!,
        snippet: '<tag>launch</tag>',
        snippetRanges: [[5, 11]],
        href: '/chat/' + CNV + '?message=' + msg,
      },
    ],
  };
  const groups = coreResultGroups([data], context);
  expect(groups[0]?.items[0]?.item).toMatchObject({
    href: '/chat/launch?message=' + msg,
    subtitle: '<tag>launch</tag>',
    subtitleRanges: [[5, 11]],
  });
});
