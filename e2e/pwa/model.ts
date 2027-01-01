import type { CreationForm } from '@koda/contracts/entities/agent';
import type { FakeReply } from '../../test/fake-provider-http';

/** What the fake model says, as a server of chat completions streams it. */

type Choice = { delta: unknown; finish_reason?: string };
const line = (choices: Choice[]) => {
  const chunk = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fake' };
  return `data: ${JSON.stringify({ ...chunk, choices: choices.map((one) => ({ index: 0, ...one })) })}\n\n`;
};
const stream = (deltas: unknown[], end: string): FakeReply => ({
  status: 200,
  headers: { 'content-type': 'text/event-stream' },
  chunks: [
    ...deltas.map((delta) => line([{ delta }])),
    line([{ delta: {}, finish_reason: end }]),
    'data: [DONE]\n\n',
  ],
});

export const textReply = (parts: readonly string[]): FakeReply =>
  stream(
    parts.map((content) => ({ role: 'assistant', content })),
    'stop',
  );

let calls = 0;
export function toolCall(name: string, args: Record<string, unknown>): FakeReply {
  calls += 1;
  const call = { name, arguments: JSON.stringify(args) };
  const id = `call_${calls.toString()}`;
  return stream(
    [{ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: call }] }],
    'tool_calls',
  );
}

/** An agent that asks before it changes something. */
export const agentForm = (model: { providerId: string; modelId: string }): CreationForm => ({
  ...{ templateId: null, name: 'Rune', role: 'Helper', description: '', effort: 'medium' },
  mascot: { seed: 'rune', shape: 'cloud', hue: 'moss', accessory: 'none' },
  ...model,
  instructions: 'Do exactly what the user asks, then say done.',
  ...{ tools: [], skills: [], disabledSkills: [], knowledge: [] },
  permissions: {
    ...{ mode: 'ask', audience: 'only-me', canSendMessages: false },
    ...{ canSpendMoney: false, canDeleteFiles: false, canPublish: false },
  },
});
