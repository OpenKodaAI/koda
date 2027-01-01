import { expect, it } from 'vitest';
import { mentionsUser } from './mentions';

const person = { name: 'Ada Lovelace', agents: ['Nova', 'Pixel'] };
const calls = (text: string, who = person) => mentionsUser(text, who);

it.each([
  '@you, the build is red.',
  'The build is red, @You.',
  'Pronto, @você pode revisar.',
  '@Ada Lovelace: two drafts wait.',
  'Two drafts wait (@ada).',
  'Done.\n@Ada',
])('L25 §5.2, R5678: %j calls the person', (text) => expect(calls(text)).toBe(true));

it.each([
  'Ada, the build is red.',
  'Thank you.',
  '@young is the name of a branch.',
  '@Nova has the rest.',
  'Install `@you/tools` first.',
  'Install @you/tools first.',
  'Write to me@you.example or ada@ada.example.',
  '```\nping @you\n```',
  '```\nping @you',
  '@@you',
  '',
])('L25 §5.2, R5678: %j calls nobody', (text) => expect(calls(text)).toBe(false));

it('L25 §5.2, R5678: a first name that an agent has is that agent', () => {
  const who = { name: 'Nova Reis', agents: ['Nova'] };
  expect(calls('@Nova, please look.', who)).toBe(false);
  expect(calls('@Nova Reis, please look.', who)).toBe(true);
});
it('a name with signs of its own is a name and no pattern', () => {
  expect(calls('@A.B (x)', { name: 'A.B (x)', agents: [] })).toBe(true);
  expect(calls('@AxB', { name: 'A.B (x)', agents: [] })).toBe(false);
});
