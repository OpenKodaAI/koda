import { expect, it } from 'vitest';
import { item, mcpItem } from '../../../../test/fixtures/codex-frames';
import { decode } from './events';

const codex = (frame: unknown) => decode('codex', frame);
const requested = (kind: Parameters<typeof decode>[0], frame: unknown) =>
  decode(kind, frame).find((e) => e.type === 'tool.requested')?.view;

it('R5855 the row of a tool says what it is and on what, in every runtime', () => {
  const claude = (name: string, input: object) =>
    requested('claude-cli', {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'c', name, input }] },
    });
  const copilot = (data: object) =>
    requested('copilot', { type: 'tool.execution_start', data: { toolCallId: 'c', ...data } });
  const acp = (update: object) =>
    requested('acp', { sessionUpdate: 'tool_call', toolCallId: 'c', ...update });
  const command = { kind: 'run', target: 'pnpm test' };
  const mcp = { kind: 'tool', name: 'mcp__koda__create_agent', target: null };

  expect(requested('codex', item('started', mcpItem('koda', 'create_agent')))).toEqual(mcp);
  expect(claude('mcp__koda__create_agent', {})).toEqual(mcp);
  expect(
    copilot({ toolName: 'koda-x', mcpServerName: 'koda', mcpToolName: 'create_agent' }),
  ).toEqual(mcp);

  const run = { type: 'commandExecution', id: 'c', command: 'pnpm test' };
  expect(requested('codex', item('started', run))).toMatchObject(command);
  expect(claude('Bash', { command: 'pnpm test' })).toMatchObject(command);
  expect(copilot({ toolName: 'bash', arguments: { command: 'pnpm test' } })).toMatchObject(command);
  expect(acp({ kind: 'execute', rawInput: { command: 'pnpm test' } })).toMatchObject(command);

  const dynamic = { type: 'dynamicToolCall', id: 'c', namespace: null, tool: 'open_page' };
  expect(requested('codex', item('started', dynamic))).toMatchObject({ name: 'open_page' });
  const change = { type: 'fileChange', id: 'c', changes: [{ path: 'src/a.ts' }] };
  expect(requested('codex', item('started', change))).toMatchObject({
    kind: 'edit',
    target: 'src/a.ts',
  });
  expect(claude('Read', { file_path: 'README.md' })).toMatchObject({
    kind: 'read',
    target: 'README.md',
  });
  expect(acp({ kind: 'read', title: 'Read notes', locations: [{ path: 'notes.md' }] })).toEqual({
    kind: 'read',
    name: 'read',
    target: 'notes.md',
  });
  expect(acp({ title: 'Ask the calendar' })).toMatchObject({
    kind: 'tool',
    name: 'Ask the calendar',
  });
});

it('R5854 a tool that failed brings what it said, in every runtime', () => {
  const message = 'fork: no such repository';
  const ended = [
    codex(item('completed', mcpItem('github', 'fork', { status: 'failed', error: { message } }))),
    codex(
      item(
        'completed',
        mcpItem('github', 'fork', {
          status: 'failed',
          result: { content: [{ type: 'text', text: message }] },
        }),
      ),
    ),
    codex(
      item('completed', {
        type: 'commandExecution',
        id: 'c',
        status: 'failed',
        exitCode: 1,
        aggregatedOutput: message,
      }),
    ),
    ...[message, [{ type: 'text', text: message }]].map((content) =>
      decode('claude-cli', {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'c', is_error: true, content }],
        },
      }),
    ),
    decode('copilot', {
      type: 'tool.execution_complete',
      data: { toolCallId: 'c', success: false, error: { message } },
    }),
  ];
  for (const events of ended)
    expect(events).toMatchObject([{ type: 'tool.finished', status: 'error', message }]);
});

it('R5855 a web search of Codex has no state, and is not a failure', () => {
  const search = { type: 'webSearch', id: 'w', query: '', action: null, results: null };
  expect(codex(item('started', search))).toMatchObject([
    { view: { kind: 'web', name: 'web_search', target: null } },
    { type: 'tool.started' },
  ]);
  expect(codex(item('completed', { ...search, query: 'koda app' }))).toMatchObject([
    { type: 'tool.requested', view: { target: 'koda app' } },
    { type: 'tool.finished', status: 'ok' },
  ]);
});

it('R5856 a name, an id or a list that is longer than Koda keeps does not end the turn', () => {
  const long = 'x'.repeat(400);
  const [first] = codex(item('started', mcpItem('server', long, { id: long })));
  const [last] = codex(
    item('completed', mcpItem('server', long, { id: long, status: 'completed' })),
  );
  expect(first).toMatchObject({ callId: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect(last).toMatchObject({ callId: (first as { callId: string }).callId });
  const entries = Array.from({ length: 150 }, () => ({ content: 'a', status: 'pending' }));
  expect(decode('acp', { sessionUpdate: 'plan', entries })).toHaveLength(1);
  const chunk = { sessionUpdate: 'agent_message_chunk', messageId: long };
  expect(decode('acp', { ...chunk, content: { type: 'text', text: 'hi' } })).toHaveLength(1);
});
