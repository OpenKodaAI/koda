import type { FakeScriptInput } from '../../fake-model';

/**
 * Named run fixtures (M3 breakdown §2.6): fake-model scripts shared by the Core tests, the contract
 * suites (both legs) and the mock Core. JSON-safe (no RegExp), so `test.fakeModel.load` takes them
 * unchanged. Usage numbers are fixture values for the fake brand, never shown as real figures.
 */

/** A plain text reply. */
export const textReply = {
  turns: [{ stream: [{ text: 'Hello! How can I help?' }], usage: { input: 120, output: 8 } }],
} satisfies FakeScriptInput;

/** A `write_file` call that needs approval under `ask`, then a closing reply. */
export const writeNeedsApproval = {
  turns: [
    {
      stream: [
        { text: 'I will write the file.' },
        { toolCall: { name: 'write_file', args: { path: 'notes.md', content: '# Notes\n' } } },
      ],
      usage: { input: 200, output: 30 },
    },
    {
      when: { toolResultFor: 'write_file' },
      stream: [{ text: 'Done: notes.md is written.' }],
      usage: { input: 260, output: 9 },
    },
  ],
} satisfies FakeScriptInput;

/** One `shell` call, then a reply. */
export const shellCall = {
  turns: [
    {
      stream: [{ toolCall: { name: 'shell', args: { command: 'echo hi' } } }],
      usage: { input: 150, output: 12 },
    },
    {
      when: { toolResultFor: 'shell' },
      stream: [{ text: 'The command printed "hi".' }],
      usage: { input: 190, output: 10 },
    },
  ],
} satisfies FakeScriptInput;

/** A `send`-class fixture tool call (`fixture_send`, test builds only). */
export const sendClassCall = {
  turns: [
    {
      stream: [
        { toolCall: { name: 'fixture_send', args: { to: 'someone@example.com', body: 'Hi' } } },
      ],
      usage: { input: 180, output: 20 },
    },
    {
      when: { toolResultFor: 'fixture_send' },
      stream: [{ text: 'Sent.' }],
      usage: { input: 220, output: 3 },
    },
  ],
} satisfies FakeScriptInput;

/** Usage large enough to cross the seeded run budget ($5 equivalent) on a priced fake model. */
export const budgetCrossing = {
  turns: [
    { stream: [{ text: 'Working…' }], usage: { input: 1_000_000, output: 200_000, costUsd: 4.5 } },
    {
      stream: [{ text: 'Still working…' }],
      usage: { input: 1_000_000, output: 200_000, costUsd: 4.5 },
    },
  ],
} satisfies FakeScriptInput;

/** A 10,000-token reply (≈ 40,000 characters), streamed in 400-character chunks. */
export const longReply = {
  turns: [
    {
      stream: [{ text: 'lorem ipsum '.repeat(3_334).slice(0, 40_000), chunkSize: 400 }],
      usage: { input: 150, output: 10_000 },
    },
  ],
} satisfies FakeScriptInput;

export const RUN_FIXTURES = {
  textReply,
  writeNeedsApproval,
  shellCall,
  sendClassCall,
  budgetCrossing,
  longReply,
} as const;
export type RunFixtureName = keyof typeof RUN_FIXTURES;
