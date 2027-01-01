/**
 * Run scripts of the mock Core: the shape of the fake model's script (`test/fake-model`,
 * L28 §5.2) without its Zod schema, and the named run fixtures of `test/fixtures/runs` (M3
 * breakdown §2.6), copied here because renderer code may not import `test/`. A unit test
 * (`scripts.test.ts`) keeps the copy equal to the fixtures the Core tests and contract suites use.
 */

export interface ScriptText {
  text: string;
  chunkSize?: number;
  tokenMs?: number;
  delayMs?: number;
}

export interface ScriptToolCall {
  delayMs?: number;
  toolCall: { name: string; args: Record<string, unknown> };
}

export type ScriptItem = ScriptText | ScriptToolCall;

export interface ScriptTurn {
  when?: { toolResultFor?: string };
  stream: ScriptItem[];
  usage?: {
    input: number;
    output: number;
    costUsd?: number;
    estimated?: boolean;
    cacheRead?: number;
    cacheWrite?: number;
  };
}

export interface RunScript {
  turns: ScriptTurn[];
}

const textReply: RunScript = {
  turns: [{ stream: [{ text: 'Hello! How can I help?' }], usage: { input: 120, output: 8 } }],
};

const writeNeedsApproval: RunScript = {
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
};

const shellCall: RunScript = {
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
};

const sendClassCall: RunScript = {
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
};

const budgetCrossing: RunScript = {
  turns: [
    { stream: [{ text: 'Working…' }], usage: { input: 1_000_000, output: 200_000, costUsd: 4.5 } },
    {
      stream: [{ text: 'Still working…' }],
      usage: { input: 1_000_000, output: 200_000, costUsd: 4.5 },
    },
  ],
};

const longReply: RunScript = {
  turns: [
    {
      stream: [{ text: 'lorem ipsum '.repeat(3_334).slice(0, 40_000), chunkSize: 400 }],
      usage: { input: 150, output: 10_000 },
    },
  ],
};

/** The named run fixtures (`RUN_FIXTURES` of `test/fixtures/runs`). */
export const MOCK_RUN_SCRIPTS = {
  textReply,
  writeNeedsApproval,
  shellCall,
  sendClassCall,
  budgetCrossing,
  longReply,
} as const satisfies Record<string, RunScript>;

export type MockRunScriptName = keyof typeof MOCK_RUN_SCRIPTS;

export function isScriptName(name: string): name is MockRunScriptName {
  return Object.hasOwn(MOCK_RUN_SCRIPTS, name);
}

/** Tool names whose calls ask under the default mode (`ask`, L09 §5.2): the approval fixture. */
export const ASKING_TOOLS: ReadonlySet<string> = new Set(['write_file', 'fixture_send']);
