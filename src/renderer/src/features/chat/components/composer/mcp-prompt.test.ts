import { expect, it } from 'vitest';
import { promptDraft } from './mcp-prompt';

const user = { role: 'user', content: { type: 'text', text: 'Question' } } as const;
const labels = { user: 'Owner', assistant: 'Helper' };
it('keeps conversation order and labels multiple roles in plain text', () => {
  expect(
    promptDraft(
      'Intro',
      [user, { role: 'assistant', content: { type: 'text', text: 'Answer' } }],
      labels,
    ),
  ).toEqual({ draft: 'Intro\nOwner: Question\n\nHelper: Answer' });
  expect(
    promptDraft(
      '',
      [
        {
          role: 'user',
          content: { type: 'resource', resource: { uri: 'fixture://doc', text: 'Read me' } },
        },
      ],
      labels,
    ),
  ).toEqual({ draft: 'Read me' });
});
it('rejects unsupported, malformed and empty prompts without partial insertion', () => {
  for (const type of ['audio', 'image', 'resource', 'resource_link', 'text', 'unknown']) {
    expect(promptDraft('Intro', [user, { role: 'assistant', content: { type } }], labels)).toEqual({
      error: 'unsupported',
    });
  }
  expect(promptDraft('Intro', [], labels)).toEqual({ error: 'unsupported' });
});
it('includes the existing draft, separator and command prefix in the send limit', () => {
  const before = 'b'.repeat(100_000 - user.content.text.length - 1);
  expect(promptDraft(before, [user], labels)).toEqual({ draft: before + '\nQuestion' });
  expect(promptDraft(before, [user], labels, true)).toEqual({ error: 'tooLong' });
  expect(promptDraft(before + 'b', [user], labels)).toEqual({ error: 'tooLong' });
});
