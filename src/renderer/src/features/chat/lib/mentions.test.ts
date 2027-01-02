import {
  arrowOverMention,
  canonicalMentions,
  insertAroundMentions,
  deleteMention,
  linkMentions,
  mentionedAgents,
  mentionId,
  mentionRanges,
  snapSelection,
  splitMentions,
} from './mentions';

const agents = [
  { id: 'nova', name: 'Nova' },
  { id: 'rune', name: 'Rune' },
  { id: 'novak', name: 'Novak' },
];

describe('mentions of other things (L19 §5.1.2)', () => {
  const things = [
    { id: 'integration:google-calendar', name: 'Google Calendar', reference: 'integration' },
    { id: 'integration:google-drive', name: 'Google Drive', reference: 'integration' },
    { id: 'server:mcp_1', name: 'Nova Poshta', reference: 'server' },
    { id: 'server:mcp_2', name: 'plano [v2]', reference: 'server' },
    { id: 'server:mcp_3', name: 'Ação', reference: 'server' },
    { id: 'task:tsk_1', name: 'KODA-1', reference: 'task' },
    { id: 'task:tsk_12', name: 'KODA-12', reference: 'task' },
  ] as const;
  const all = [...things, ...agents];
  const found = (text: string) => mentionRanges(text, all).map(({ target }) => target.id);

  it('finds the whole name, also with spaces, accents and numbers', () => {
    expect(found('veja @google calendar e @koda-12, depois @ação.')).toEqual([
      'integration:google-calendar',
      'task:tsk_12',
      'server:mcp_3',
    ]);
    expect(found('@Açãozinha @KODA-123')).toEqual([]);
  });

  it('takes an agent before anything else, as the Core does', () => {
    expect(found('@Nova Poshta')).toEqual(['nova']);
  });

  it('links a name that holds markdown', () => {
    expect(linkMentions('abra @plano [v2].', all)).toBe(
      'abra [@plano \\[v2\\]](#mention:server:mcp_2).',
    );
    expect(mentionId('#mention:server:mcp_2')).toBe('server:mcp_2');
  });
});

describe('mentions', () => {
  it('finds mentioned agents once, in order, ignoring case', () => {
    const found = mentionedAgents('@rune can you ask @NOVA? cc @rune', agents);
    expect(found.map((a) => a.id)).toEqual(['rune', 'nova']);
  });

  it('needs a boundary on both sides', () => {
    expect(mentionedAgents('mail me@nova.dev', agents)).toEqual([]);
    expect(mentionedAgents('@novakid', agents)).toEqual([]);
    expect(mentionedAgents('@novak', agents).map((a) => a.id)).toEqual(['novak']);
    expect(mentionedAgents('(@nova)', agents).map((a) => a.id)).toEqual(['nova']);
  });

  it('links mentions with the agent name, leaving code alone', () => {
    const out = linkMentions('Ask @nova, not `@rune`:\n```\n@rune\n```\nthen @Rune.', agents);
    expect(out).toBe(
      'Ask [@Nova](#mention:nova), not `@rune`:\n```\n@rune\n```\nthen [@Rune](#mention:rune).',
    );
  });

  it('reads the agent id back from a link', () => {
    expect(mentionId('#mention:nova')).toBe('nova');
    expect(mentionId('https://example.com')).toBeUndefined();
    expect(mentionId(undefined)).toBeUndefined();
  });

  it('finds mention ranges and splits text around them', () => {
    expect(
      mentionRanges('hi @nova and @Rune.', agents).map((r) => [r.start, r.end, r.target.id]),
    ).toEqual([
      [3, 8, 'nova'],
      [13, 18, 'rune'],
    ]);
    expect(splitMentions('hi @nova!', agents)).toEqual([
      { kind: 'text', text: 'hi ' },
      { kind: 'mention', text: '@nova', target: agents[0] },
      { kind: 'text', text: '!' },
    ]);
    expect(splitMentions('no mentions', agents)).toEqual([{ kind: 'text', text: 'no mentions' }]);
  });

  it('deletes a whole mention with backspace after it or delete before it', () => {
    expect(deleteMention('hi @nova ok', 8, 'Backspace', agents)).toEqual({
      text: 'hi  ok',
      caret: 3,
    });
    expect(deleteMention('hi @nova ok', 3, 'Delete', agents)).toEqual({ text: 'hi  ok', caret: 3 });
    expect(deleteMention('hi @nova ok', 7, 'Backspace', agents)).toBeNull();
    expect(deleteMention('hi @novx', 8, 'Backspace', agents)).toBeNull();
  });

  it('gives mentions the agent casing', () => {
    expect(canonicalMentions('hey @nova and @RUNE, me@nova.dev', agents)).toBe(
      'hey @Nova and @Rune, me@nova.dev',
    );
  });

  describe('atomic mentions', () => {
    // 'hi @nova ok': the mention spans 3..8.
    const text = 'hi @nova ok';

    it('snaps a caret inside a mention to its nearest edge', () => {
      expect(snapSelection(text, { start: 4, end: 4 }, agents)).toMatchObject({ start: 3, end: 3 });
      expect(snapSelection(text, { start: 7, end: 7 }, agents)).toMatchObject({ start: 8, end: 8 });
      expect(snapSelection('@nova', { start: 2, end: 2 }, agents).start).toBe(0);
      expect(snapSelection('@nova', { start: 3, end: 3 }, agents).start).toBe(5);
      // A tie goes to the end.
      expect(snapSelection('@novak', { start: 3, end: 3 }, agents).start).toBe(6);
      expect(snapSelection(text, { start: 1, end: 1 }, agents)).toEqual({ start: 1, end: 1 });
      expect(snapSelection(text, { start: 8, end: 8 }, agents)).toEqual({ start: 8, end: 8 });
    });

    it('grows a selection that cuts a mention to cover it, keeping the direction', () => {
      expect(snapSelection(text, { start: 1, end: 5, direction: 'forward' }, agents)).toEqual({
        start: 1,
        end: 8,
        direction: 'forward',
      });
      expect(snapSelection(text, { start: 5, end: 10, direction: 'backward' }, agents)).toEqual({
        start: 3,
        end: 10,
        direction: 'backward',
      });
      expect(snapSelection('@nova @rune', { start: 2, end: 8 }, agents)).toEqual({
        start: 0,
        end: 11,
      });
    });

    it('steps the caret over a whole mention with the arrows', () => {
      const at = (caret: number) => ({ start: caret, end: caret });
      expect(arrowOverMention(text, at(3), 'ArrowRight', false, agents)).toEqual({
        start: 8,
        end: 8,
        direction: 'none',
      });
      expect(arrowOverMention(text, at(8), 'ArrowLeft', false, agents)).toMatchObject({
        start: 3,
        end: 3,
      });
      expect(arrowOverMention(text, at(8), 'ArrowRight', false, agents)).toBeNull();
      expect(arrowOverMention(text, at(2), 'ArrowRight', false, agents)).toBeNull();
      // Without Shift a selection collapses natively.
      expect(arrowOverMention(text, { start: 3, end: 8 }, 'ArrowLeft', false, agents)).toBeNull();
    });

    it('extends a selection over a whole mention with Shift', () => {
      expect(
        arrowOverMention(
          text,
          { start: 2, end: 3, direction: 'forward' },
          'ArrowRight',
          true,
          agents,
        ),
      ).toEqual({ start: 2, end: 8, direction: 'forward' });
      expect(arrowOverMention(text, { start: 8, end: 8 }, 'ArrowLeft', true, agents)).toEqual({
        start: 3,
        end: 8,
        direction: 'backward',
      });
      // Shrinking back over it from the other side.
      expect(
        arrowOverMention(
          text,
          { start: 8, end: 10, direction: 'backward' },
          'ArrowLeft',
          true,
          agents,
        ),
      ).toEqual({ start: 3, end: 10, direction: 'backward' });
      expect(
        arrowOverMention(
          text,
          { start: 3, end: 8, direction: 'forward' },
          'ArrowLeft',
          true,
          agents,
        ),
      ).toEqual({ start: 3, end: 3, direction: 'forward' });
    });

    it('never types inside or flush against a mention', () => {
      // Plain typing away from mentions is left to the browser.
      expect(insertAroundMentions(text, { start: 1, end: 1 }, 'x', agents)).toBeNull();
      expect(insertAroundMentions(text, { start: 8, end: 8 }, ' ', agents)).toBeNull();
      expect(insertAroundMentions(text, { start: 8, end: 8 }, ',', agents)).toBeNull();
      // A letter right after the name would turn it into @novax.
      expect(insertAroundMentions(text, { start: 8, end: 8 }, 'x', agents)).toEqual({
        text: 'hi @nova x ok',
        caret: 10,
      });
      // Right before the @ it would turn it into x@nova.
      expect(insertAroundMentions(text, { start: 3, end: 3 }, 'x', agents)).toEqual({
        text: 'hi x @nova ok',
        caret: 4,
      });
      expect(insertAroundMentions(text, { start: 3, end: 3 }, '(', agents)).toBeNull();
      // A selection cutting the mention replaces all of it.
      expect(insertAroundMentions(text, { start: 5, end: 10 }, 'yo', agents)).toEqual({
        text: 'hi yok',
        caret: 5,
      });
      // Even a stray caret inside one types at its edge.
      expect(insertAroundMentions(text, { start: 5, end: 5 }, 'x', agents)).toEqual({
        text: 'hi x @nova ok',
        caret: 4,
      });
    });
  });
});
