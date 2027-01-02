import { expect, it, vi } from 'vitest';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { registry } from '../install/registry';
import { agent, configurable, values, type Option } from './acp-fixture';
import { all } from './fixture';

type Vendor = Exclude<keyof typeof registry, 'acp' | 'claude-cli' | 'codex' | 'copilot'>;

/** The options of `session/new` as the real program of each vendor sends them, signed in. */
const mode = (currentValue: string, ...ids: string[]): Option => ({
  id: 'mode',
  category: 'mode',
  currentValue,
  options: values(...ids),
});
const model: Option = { id: 'model', category: 'model', currentValue: 'x', options: values('x') };
const OPTIONS: Record<Vendor, () => Option[]> = {
  antigravity: () => [model, mode('accept-edits', 'default', 'accept-edits', 'auto', 'plan')],
  grok: () => [model],
  vibe: () => [mode('accept-edits', 'ask', 'accept-edits', 'auto-approve'), model],
  kimi: () => [model, mode('auto', 'default', 'plan', 'auto', 'yolo')],
  qwen: () => [mode('auto', 'plan', 'default', 'auto-edit', 'auto', 'yolo'), model],
  minimax: () => [
    {
      id: 'permissionMode',
      category: '_permission',
      currentValue: 'auto',
      options: values('default', 'auto', 'bypassPermissions'),
    },
    model,
  ],
  opencode: () => [model, mode('plan', 'build', 'plan')],
};
/** The mode of each program in which it asks, and the one in which it plans, if it has one. */
const ASKING: Record<Vendor, [asks: string, plans: string] | null> = {
  antigravity: ['default', 'plan'],
  grok: null,
  vibe: ['ask', 'ask'],
  kimi: ['default', 'plan'],
  qwen: ['default', 'plan'],
  minimax: null,
  opencode: ['build', 'plan'],
};

function vendor(kind: Vendor, permissionMode: PermissionMode, options = OPTIONS[kind]()) {
  const answer = configurable(options);
  const f = agent((method, params) => {
    const reply = answer(method, params);
    if (method !== 'session/new' || kind !== 'minimax' || !reply || !('result' in reply))
      return reply;
    const availableModes = ['default', 'plan'].map((id) => ({ id, name: id }));
    return {
      result: { ...(reply.result as object), modes: { currentModeId: 'plan', availableModes } },
    };
  });
  const { session } = registry[kind];
  if (session) f.launch.session = session;
  f.start.installation = kind;
  f.start.permissionMode = permissionMode;
  return { ...f, options };
}

for (const kind of Object.keys(ASKING) as Vendor[])
  it.each(['ask', 'auto-edit', 'plan'] as const)(
    `L05 AC 45 R5912: ${kind} starts in the mode that asks, whatever it was left in (%s)`,
    async (permissionMode) => {
      const f = vendor(kind, permissionMode);
      if (kind === 'minimax' && permissionMode === 'ask')
        return expect(f.runtime.start(f.start)).rejects.toMatchObject({
          code: 'runtime.blocked_by_policy',
        });
      await f.runtime.start(f.start);
      const current = f.options.find((option) => option.id === 'mode')?.currentValue;
      const expected = ASKING[kind];
      if (expected) expect(current).toBe(expected[permissionMode === 'plan' ? 1 : 0]);
      if (kind === 'minimax') {
        expect(f.options[0]?.currentValue).toBe('default');
        const set = f.calls.find(([method]) => method === 'session/set_mode');
        expect(set?.[1]).toBe(permissionMode === 'plan' ? undefined : 'default');
      }
      if (kind === 'grok')
        expect(f.peers[0].out).toContainEqual(
          expect.objectContaining({
            method: 'session/new',
            params: expect.objectContaining({ _meta: { yoloMode: false, autoMode: false } }),
          }),
        );
    },
  );

it.each([
  ['kimi', [model, mode('auto', 'auto', 'yolo')]],
  ['kimi', [model]],
  ['minimax', [model]],
] as const)(
  'L05 AC 45 R5912: %s does not start when it no longer offers the mode that asks',
  async (kind, options) => {
    const { runtime, start } = vendor(
      kind,
      'auto-edit',
      options.map((one) => ({ ...one })),
    );
    await expect(runtime.start(start)).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  },
);

it('L05 §5.7 R5912: an unknown agent is never put into `auto` to accept edits', async () => {
  const option = mode('plan', 'default', 'auto', 'plan');
  const { runtime, start } = agent(configurable([option, model]));
  start.permissionMode = 'auto-edit';
  await runtime.start(start);
  expect(option.currentValue).toBe('default');
});

it('L05 §5.6 R5912: a request that repeats only its id is judged by what its call said', async () => {
  const { runtime, start, turn, deps, peers } = vendor('kimi', 'ask');
  const [peer] = peers;
  const answer = peer.input.getMockImplementation();
  const say = (method: string, params: object, id?: number) =>
    peer.emit({
      jsonrpc: '2.0',
      method,
      params: { sessionId: 'sid', ...params },
      ...(id && { id }),
    });
  // As Kimi Code writes it: the input is the text of the call, and the request has no kind.
  const call = (id: string, kind: string, input: object) => {
    const content = [{ type: 'content', content: { type: 'text', text: JSON.stringify(input) } }];
    const update = { sessionUpdate: 'tool_call', toolCallId: id, title: 'Bash', kind, content };
    say('session/update', { update: { ...update, status: 'pending' } });
  };
  const asks = ['one', 'two', 'never-said'];
  let prompt: unknown;
  const ask = (at: number) => {
    const options = [{ optionId: 'no', name: 'Reject', kind: 'reject_once' }];
    const text = { type: 'text', text: 'Requesting approval' };
    const content = [{ type: 'content', content: text }];
    const toolCall = { toolCallId: asks[at], title: 'Bash', content };
    say('session/request_permission', { toolCall, options }, 40 + at);
  };
  peer.input.mockImplementation((message) => {
    const { id, method } = message;
    if (method === 'session/prompt') {
      prompt = id;
      call('one', 'execute', { command: 'ls' });
      call('two', 'edit', { path: '/a' });
      ask(0);
    } else if (method) answer?.(message);
    else if (Number(id) < 40 + asks.length - 1) ask(Number(id) - 39);
    else peer.emit({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn' } });
  });
  const handle = await runtime.start(start);
  await runtime.send(handle, turn);
  const events = await all(runtime.events(handle));
  const asked = vi.mocked(deps.permission).mock.calls.map(([, , request]) => request);
  expect(asked).toMatchObject([
    { callId: 'one', tool: 'execute', input: { rawInput: { command: 'ls' } } },
    { callId: 'two', tool: 'edit', input: { rawInput: { path: '/a' } } },
    { callId: 'never-said', tool: 'other' },
  ]);
  expect(events).toContainEqual(
    expect.objectContaining({ type: 'tool.requested', callId: 'one', input: { command: 'ls' } }),
  );
});
