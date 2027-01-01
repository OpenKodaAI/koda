import type { SidebarSection } from '@/domain';
import { canDrop, moveItem, moveSection, refKey, sortRows } from './sidebar-model';
import { resetSidebarStore, useSidebarStore } from './sidebar-store';

const fixture: SidebarSection[] = [
  {
    id: 'launch',
    name: 'Launch',
    kind: 'custom',
    collapsed: false,
    items: [
      { kind: 'conversation', conversationId: 'a' },
      { kind: 'conversation', conversationId: 'b' },
      { kind: 'conversation', conversationId: 'c' },
    ],
  },
  {
    id: 'agents',
    name: 'Agents',
    kind: 'agents',
    collapsed: false,
    items: [{ kind: 'conversation', conversationId: 'd' }],
  },
  {
    id: 'projects',
    name: 'Projects',
    kind: 'projects',
    collapsed: false,
    items: [{ kind: 'repo', repoId: 'web' }],
  },
];

const ids = (section: SidebarSection | undefined) => section?.items.map(refKey) ?? [];
const store = () => useSidebarStore.getState();
const section = (id: string) => store().sections?.find((s) => s.id === id);

describe('sidebar model', () => {
  it('reorders a row within its section using insertion indexes', () => {
    const moved = moveItem(fixture, 'conversation:a', 'launch', 3);
    expect(ids(moved[0])).toEqual(['conversation:b', 'conversation:c', 'conversation:a']);
    const back = moveItem(moved, 'conversation:a', 'launch', 0);
    expect(ids(back[0])).toEqual(['conversation:a', 'conversation:b', 'conversation:c']);
  });

  it('treats dropping a row onto its own slot as a no-op', () => {
    expect(moveItem(fixture, 'conversation:b', 'launch', 2)).toBe(fixture);
    expect(moveItem(fixture, 'conversation:b', 'launch', 1)).toBe(fixture);
  });

  it('moves a row into another section', () => {
    const moved = moveItem(fixture, 'conversation:b', 'agents', 0);
    expect(ids(moved[0])).toEqual(['conversation:a', 'conversation:c']);
    expect(ids(moved[1])).toEqual(['conversation:b', 'conversation:d']);
  });

  it('refuses rows a built-in section does not hold', () => {
    expect(canDrop(fixture[2]!, { kind: 'conversation', conversationId: 'a' })).toBe(false);
    expect(moveItem(fixture, 'conversation:a', 'projects', 0)).toBe(fixture);
    expect(moveItem(fixture, 'repo:web', 'agents', 0)).toBe(fixture);
    expect(ids(moveItem(fixture, 'repo:web', 'launch', 1)[0])).toContain('repo:web');
  });

  it('moves sections with insertion indexes', () => {
    expect(moveSection(fixture, 'launch', 3).map((s) => s.id)).toEqual([
      'agents',
      'projects',
      'launch',
    ]);
    expect(moveSection(fixture, 'projects', 0).map((s) => s.id)).toEqual([
      'projects',
      'launch',
      'agents',
    ]);
    expect(moveSection(fixture, 'agents', 2)).toBe(fixture);
  });

  it('sorts rows, keeping pinned rows first', () => {
    const rows = [
      { key: 'x', title: 'Zed', unread: 0, updatedAt: '2026-01-03T00:00:00Z' },
      { key: 'y', title: 'Amy', unread: 2, updatedAt: '2026-01-01T00:00:00Z' },
      { key: 'z', title: 'Max', unread: 0, updatedAt: '2026-01-02T00:00:00Z', pinned: true },
    ];
    expect(sortRows(rows, 'manual').map((r) => r.key)).toEqual(['z', 'x', 'y']);
    expect(sortRows(rows, 'recent').map((r) => r.key)).toEqual(['z', 'x', 'y']);
    expect(sortRows(rows, 'unread').map((r) => r.key)).toEqual(['z', 'y', 'x']);
    expect(sortRows(rows, 'name').map((r) => r.key)).toEqual(['z', 'y', 'x']);
  });
});

describe('sidebar store', () => {
  beforeEach(() => {
    resetSidebarStore();
    store().seed(fixture);
  });

  it('seeds once and keeps the user layout afterwards', () => {
    store().renameSection('launch', 'Ship it');
    store().seed(fixture);
    expect(section('launch')?.name).toBe('Ship it');
  });

  it('toggles collapse and collapses the others', () => {
    store().toggleSection('agents');
    expect(section('agents')?.collapsed).toBe(true);
    store().toggleSection('agents');
    expect(section('agents')?.collapsed).toBe(false);
    store().collapseOthers('projects');
    expect(store().sections?.map((s) => s.collapsed)).toEqual([true, true, false]);
  });

  it('ignores blank names', () => {
    store().renameSection('launch', '   ');
    expect(section('launch')?.name).toBe('Launch');
  });

  it('adds and deletes custom sections only', () => {
    const id = store().addSection('Later');
    expect(section(id)).toMatchObject({ name: 'Later', kind: 'custom', items: [] });
    store().deleteSection(id);
    store().deleteSection('agents');
    expect(store().sections?.map((s) => s.id)).toEqual(['launch', 'agents', 'projects']);
  });

  it('moves rows between sections and reorders sections', () => {
    store().moveItem('conversation:c', 'agents', 1);
    expect(ids(section('agents'))).toEqual(['conversation:d', 'conversation:c']);
    store().moveSection('projects', 0);
    expect(store().sections?.[0]?.id).toBe('projects');
  });
});
