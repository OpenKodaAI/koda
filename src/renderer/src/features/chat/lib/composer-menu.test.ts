import { applyEntry, detectTrigger, filterEntries, groupEntries } from './composer-menu';

describe('detectTrigger', () => {
  it('finds a slash command only at the start', () => {
    expect(detectTrigger('/pl', 3)).toEqual({ kind: 'command', query: 'pl', start: 0 });
    expect(detectTrigger('hello /pl', 9)).toBeNull();
    expect(detectTrigger('/plan now', 9)).toBeNull();
  });

  it('finds a mention after whitespace or at the start', () => {
    expect(detectTrigger('@no', 3)).toEqual({ kind: 'mention', query: 'no', start: 0 });
    expect(detectTrigger('hey @ju', 7)).toEqual({ kind: 'mention', query: 'ju', start: 4 });
    expect(detectTrigger('mail@acme', 9)).toBeNull();
    expect(detectTrigger('hey @juno ', 10)).toBeNull();
    expect(detectTrigger('@juno, and', 10)).toBeNull();
  });

  it('reads a name with spaces and letters of any language', () => {
    expect(detectTrigger('veja @google cal', 16)).toEqual({
      ...{ kind: 'mention', query: 'google cal', start: 5 },
    });
    expect(detectTrigger('(@relatório de março', 20)).toMatchObject({
      query: 'relatório de março',
    });
  });

  it('only looks at text before the caret', () => {
    expect(detectTrigger('hey @ju there', 7)).toEqual({ kind: 'mention', query: 'ju', start: 4 });
  });
});

describe('filterEntries', () => {
  const entries = [
    { id: '1', value: 'nova', keywords: 'Team lead' },
    { id: '2', value: 'juno', keywords: 'Reviewer' },
    { id: '3', value: 'src/checkout/promo.ts' },
    { id: '4', value: 'innovate' },
  ];

  it('returns everything for an empty query', () => {
    expect(filterEntries(entries, '')).toHaveLength(4);
  });

  it('ranks prefix matches before substring and keyword matches', () => {
    expect(filterEntries(entries, 'nov').map((e) => e.id)).toEqual(['1', '4']);
    expect(filterEntries(entries, 'promo').map((e) => e.id)).toEqual(['3']);
    expect(filterEntries(entries, 'review').map((e) => e.id)).toEqual(['2']);
    expect(filterEntries(entries, 'NO').map((e) => e.id)).toEqual(['1', '2', '4']);
  });

  it('finds a name without its accents', () => {
    const notes = [{ id: 'r', value: 'Reunião de março.md' }];
    expect(filterEntries(notes, 'reuniao')).toEqual(notes);
    expect(filterEntries(notes, 'reunião de m')).toEqual(notes);
  });
});

describe('groupEntries', () => {
  it('keeps every group together, with a few of each', () => {
    const entries = ['a1', 'b1', 'a2', 'c1', 'a3', 'b2'].map((id) => ({ id, group: id[0]! }));
    expect(groupEntries(entries, 2).map(({ id }) => id)).toEqual(['a1', 'a2', 'b1', 'b2', 'c1']);
  });
});

describe('applyEntry', () => {
  it('replaces the trigger and query with the value and a trailing space', () => {
    const trigger = detectTrigger('hey @ju please', 7);
    expect(trigger).not.toBeNull();
    if (!trigger) return;
    expect(applyEntry('hey @ju please', trigger, 7, 'juno')).toEqual({
      text: 'hey @juno  please',
      caret: 10,
    });
  });
});
