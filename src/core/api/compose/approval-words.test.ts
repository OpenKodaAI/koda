import { describe, expect, it } from 'vitest';
import { askedOf, shortPath, toolWords, type AskedRow } from './approval-words';

const row = (
  patch: Partial<Omit<AskedRow, 'details' | 'classes'>> & {
    details?: Record<string, string | string[]>;
    classes?: string[];
  } = {},
): AskedRow => ({
  kind: 'tool',
  tool_name: 'commandExecution',
  target: null,
  subject_ref: null,
  ...patch,
  classes: JSON.stringify(patch.classes ?? []),
  details: JSON.stringify(
    Object.entries(patch.details ?? {}).flatMap(([name, values]) =>
      [values].flat().map((value) => ({ labelKey: `guardrails.detail.${name}`, value })),
    ),
  ),
});

describe('what a request asks (L25 §5.2.2)', () => {
  it('a command is named with its folder, on one line', () => {
    const folder = '/home/ada/Projects/Koda/web';
    expect(askedOf(row({ details: { command: 'pnpm test', folder } }))).toEqual({
      about: 'run',
      title: 'pnpm test',
      place: '…/Koda/web',
    });
    const long = askedOf(row({ details: { command: `echo ${'a'.repeat(300)}\nrm x` } }));
    expect(long.title).toHaveLength(120);
    expect(long.title.endsWith('…')).toBe(true);
    expect(askedOf(row({ details: { command: 'cat <<E\nsecond' } })).title).toBe('cat <<E…');
  });

  it.each([
    [`/bin/zsh -lc 'pnpm test'`, 'pnpm test'],
    [`/bin/bash -lc "git commit -m \\"it's\\""`, `git commit -m "it's"`],
    [`powershell.exe -NoProfile -Command 'npm test'`, 'npm test'],
    // The shell does more than run that line, so the title has all of it.
    [`/bin/bash -ic 'pnpm test'`, `/bin/bash -ic 'pnpm test'`],
    [`/tmp/bash -c 'pnpm test'`, `/tmp/bash -c 'pnpm test'`],
  ])('%s is named without the shell that only hands it on', (command, title) => {
    expect(askedOf(row({ details: { command } })).title).toBe(title);
  });

  it('a file is named with what happens to it', () => {
    const target = '/home/ada/Projects/Koda/docs/plan.md';
    const change = { about: 'change', title: 'plan.md', place: '…/Koda/docs' };
    expect(askedOf(row({ classes: ['write'], details: { target } }))).toEqual(change);
    expect(askedOf(row({ classes: ['delete'], details: { target } }))).toMatchObject({
      about: 'delete',
      title: 'plan.md',
    });
    expect(
      askedOf(row({ classes: ['write'], details: { target: [target, '/tmp/b.md'] } })),
    ).toMatchObject({ about: 'change', title: '' });
    expect(
      askedOf(row({ classes: ['read'], details: { target: 'C:\\Users\\Ada\\notes.txt' } })),
    ).toEqual({ about: 'read', title: 'notes.txt', place: 'C:\\Users\\Ada' });
  });

  it('a site and a recipient are named', () => {
    expect(
      askedOf(row({ classes: ['network'], details: { url: 'https://docs.test/a?b=c' } })),
    ).toEqual({ about: 'open', title: 'docs.test' });
    expect(askedOf(row({ classes: ['send'], details: { recipient: 'ada@harbour.test' } }))).toEqual(
      { about: 'send', title: 'ada@harbour.test' },
    );
    expect(askedOf(row({ kind: 'egress', target: 'registry.test' }))).toEqual({
      title: 'registry.test',
    });
  });

  it.each([
    ['commandExecution', ['execute'], 'run'],
    ['fileChange', ['write'], 'change'],
    ['Bash', ['execute'], 'run'],
    ['webSearch', ['network'], 'open'],
    ['mcpToolCall', [], undefined],
    ['runtime.tool', ['execute', 'write', 'network'], undefined],
    ['other', [], undefined],
  ])(
    'L25 AC 41: %s is no word for a person: its class says what it does',
    (tool, classes, about) => {
      expect(askedOf(row({ tool_name: tool, classes }))).toEqual({
        ...(about ? { about } : {}),
        title: '',
      });
    },
  );

  it('a tool with a name of its own is said in words', () => {
    expect(toolWords('linear_create_issue')).toBe('linear create issue');
    expect(toolWords('mcp__linear__createIssue')).toBe('linear · create issue');
    expect(toolWords('mcpToolCall')).toBe('');
    // The tools of a CLI that no rule of Koda knows by name (L05 §5.6, R5855).
    expect(toolWords('cli:codex:mcp__my-docs__find_page')).toBe('my docs · find page');
    expect(toolWords('cli:acp:edit')).toBe('');
    expect(toolWords(`cli:acp:${'0a'.repeat(20)}`)).toBe('');
  });

  it('a path keeps its end', () => {
    expect(shortPath('/home/ada')).toBe('/home/ada');
    expect(shortPath('/home/ada/a/b/c')).toBe('…/b/c');
    expect(shortPath('D:\\work\\koda\\web\\src')).toBe('…\\web\\src');
  });
});
