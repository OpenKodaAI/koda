import { describe, expect, it } from 'vitest';
import {
  filterMentionables,
  findMentionQuery,
  insertMention,
  mentionedIds,
  splitMentions,
} from './mentions';

const people = [
  { id: 'nova', name: 'Nova', keywords: 'lead' },
  { id: 'rune', name: 'Rune', keywords: 'builder' },
  { id: 'juno', name: 'Juno', keywords: 'reviewer' },
];

describe('findMentionQuery', () => {
  it('finds an @ at the start or after a space, up to the caret', () => {
    expect(findMentionQuery('@no', 3)).toEqual({ query: 'no', start: 0 });
    expect(findMentionQuery('ask @ru please', 7)).toEqual({ query: 'ru', start: 4 });
    expect(findMentionQuery('ask @', 5)).toEqual({ query: '', start: 4 });
  });

  it('ignores emails and closed mentions', () => {
    expect(findMentionQuery('me@nova.dev', 11)).toBeNull();
    expect(findMentionQuery('@Nova and', 9)).toBeNull();
  });
});

describe('filterMentionables', () => {
  it('ranks name prefixes first, then other matches, then roles', () => {
    expect(filterMentionables(people, 'n').map((p) => p.id)).toEqual(['nova', 'rune', 'juno']);
    expect(filterMentionables(people, 'review').map((p) => p.id)).toEqual(['juno']);
    expect(filterMentionables(people, '')).toHaveLength(3);
  });
});

describe('insertMention', () => {
  it('replaces the query with @Name and a space', () => {
    expect(insertMention('ask @ru now', { query: 'ru', start: 4 }, 7, 'Rune')).toEqual({
      text: 'ask @Rune now',
      caret: 10,
    });
  });
});

describe('splitMentions', () => {
  it('splits text into plain runs and known mentions', () => {
    expect(splitMentions('Ask @nova, then @Juno.', people)).toEqual([
      { kind: 'text', text: 'Ask ' },
      { kind: 'mention', text: '@nova', id: 'nova' },
      { kind: 'text', text: ', then ' },
      { kind: 'mention', text: '@Juno', id: 'juno' },
      { kind: 'text', text: '.' },
    ]);
  });

  it('leaves unknown names, partial names and emails alone', () => {
    expect(splitMentions('@Novak me@nova.dev @Zed', people)).toEqual([
      { kind: 'text', text: '@Novak me@nova.dev @Zed' },
    ]);
  });

  it('lists who was mentioned once each', () => {
    expect(mentionedIds('@Rune @Nova @rune', people)).toEqual(['rune', 'nova']);
  });
});
