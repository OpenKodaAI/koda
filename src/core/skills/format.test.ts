import { describe, expect, it } from 'vitest';
import { parseSkill, renderSkill } from './format';

const heading = 'name: weekly-plan\ndescription: Review this week with the team.';
const extra =
  'license: MIT\nallowed-tools: read shell\nmetadata:\n  koda-tools: github, slack\n  private-tag: "001"\nunknown: [alpha, beta] # kept';
const source = (header: string) =>
  Buffer.from('---\n' + header + '\n---\nBuild the plan.\n<!-- source -->\n');

describe('Agent Skills frontmatter', () => {
  it.each([
    'name: other\ndescription: Review this week with the team.',
    'name: weekly-plan\ndescription: short',
  ])('L12 AC 1: rejects a mismatched directory or short description (%s)', (header) => {
    expect(() => parseSkill('weekly-plan', source(header))).toThrowError(
      expect.objectContaining({ code: 'import.invalid' }),
    );
  });
  it('keeps unknown keys, line breaks and raw instructions intact, replacing only the CLI name', () => {
    const bytes = Buffer.from(
      source(heading + '\n' + extra)
        .toString()
        .replaceAll('\n', '\r\n'),
    );
    const parsed = parseSkill('weekly-plan', bytes);
    expect(parsed).toMatchObject({
      name: 'weekly-plan',
      title: 'Weekly plan',
      tools: ['github', 'slack'],
      instructions: 'Build the plan.\r\n<!-- source -->\r\n',
    });
    expect(renderSkill(parsed)).toEqual(bytes);
    const cli = renderSkill(parsed, true);
    expect(cli.toString()).toContain('name: koda-weekly-plan');
    expect(parseSkill('koda-weekly-plan', cli).name).toBe('weekly-plan');
    expect(renderSkill({ ...parsed, title: 'Next week' }).toString()).toContain(
      'private-tag: "001"',
    );
  });
  it.each([
    'name: repeated',
    'compatibility: ' + 'x'.repeat(501),
    'metadata: {koda-tools: 42}',
    'evil: &a [*a]',
    'evil: !bad test',
    'metadata: {koda-title: [text]}',
    'evil: ' + '['.repeat(31) + 'x' + ']'.repeat(31),
  ])('rejects invalid or dangerous YAML fields (%s)', (bad) => {
    expect(() => parseSkill('weekly-plan', source(heading + '\n' + bad))).toThrowError(
      expect.objectContaining({ code: 'import.invalid' }),
    );
  });
  it('bounds the whole source and requires valid UTF-8', () => {
    expect(() => parseSkill('weekly-plan', Buffer.alloc(262145))).toThrowError(
      expect.objectContaining({ code: 'import.too_large' }),
    );
    expect(() =>
      parseSkill('weekly-plan', Buffer.concat([source(heading), Buffer.from([255])])),
    ).toThrowError(expect.objectContaining({ code: 'import.invalid' }));
  });
});
