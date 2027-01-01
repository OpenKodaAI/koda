import { appendFileSync, realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import * as z from 'zod';

// This process emulates only the remote end of the ACP pipes. Never record raw frames.
const [trace, name, mode] = z
  .tuple([
    z.string(),
    z.enum(['Amber', 'Indigo', 'Grok']),
    z.enum([
      'ready',
      'resumable',
      'switch-model',
      'terminal',
      'override',
      'invalid-args',
      'personal',
      'unsupported',
    ]),
  ])
  .parse(process.argv.slice(2));
const sessionId = 'session-' + name;
const mark = (event: string) => appendFileSync(trace, event + '\n');
const emit = (frame: object) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
const shell = { id: 'sign-in', name: 'Sign in', type: 'terminal', args: ['auth', 'login'] };
const methods = {
  ready: [],
  resumable: [],
  'switch-model': [],
  terminal: [shell],
  override: [{ ...shell, env: { PATH: 'unsupported' } }],
  'invalid-args': [{ ...shell, args: ['auth', 'install'] }],
  personal: [{ id: 'oauth-personal', name: 'Google' }],
  unsupported: [{ id: 'browser', name: 'Browser' }],
};
const model = {
  id: 'model',
  category: 'model',
  name: 'Model',
  type: 'select',
  currentValue: 'first',
  options: [
    { value: 'first', name: 'First' },
    { value: 'selected', name: 'Selected' },
  ],
};
const effort = {
  id: 'reasoning',
  category: 'thought_level',
  name: 'Reasoning',
  type: 'select',
  currentValue: 'low',
  options: [
    { value: 'low', name: 'Low' },
    { value: 'high', name: 'High' },
  ],
};
function configOptions() {
  if (mode !== 'resumable') return [model];
  return [model, effort].map((option) => ({
    ...option,
    options: [{ group: 'main', name: 'Main', options: option.options }],
  }));
}

const request = z.object({
  id: z.union([z.string(), z.int()]),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
});
const prompt = z.tuple([z.object({ type: z.literal('text'), text: z.string() })]);
const permissionId = 'confirm';
const toolCallId = 'call-in-session';
type Id = string | number;
let pending: Id | undefined;
let turn = 0;
let previousTurns = 0;

function invalid(field: string): never {
  mark('invalid ' + field);
  process.exit(1);
}

function initialize(id: Id) {
  const home = z.string().parse(process.env.HOME);
  const vars = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'];
  if (process.platform === 'win32') vars.push('USERPROFILE', 'APPDATA', 'LOCALAPPDATA');
  if (!vars.every((key) => process.env[key] === home)) invalid('home');
  const credential = basename(home);
  if (!/^crd_[A-Za-z0-9]+$/.test(credential)) invalid('home');
  mark('initialize ' + credential);
  emit({
    id,
    result: {
      protocolVersion: 1,
      agentCapabilities: mode === 'resumable' ? { loadSession: true } : {},
      authMethods: methods[mode],
    },
  });
}

function open(id: Id, params: Record<string, unknown>) {
  if (realpathSync(z.string().parse(params.cwd)) !== realpathSync(process.cwd())) invalid('cwd');
  const bridges = z
    .array(z.object({ name: z.literal('koda') }))
    .max(1)
    .parse(params.mcpServers);
  mark(bridges.length ? 'session koda' : 'probe');
  if (mode === 'resumable' || mode === 'ready' || mode === 'switch-model')
    emit({ id, result: { sessionId, configOptions: configOptions() } });
  else emit({ id, error: { code: -32000, message: 'Sign in' } });
}

function finish(id: Id) {
  const content = { type: 'text', text: name + ' reply ' + (previousTurns + turn) };
  emit({
    method: 'session/update',
    params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content } },
  });
  emit({ id, result: { stopReason: 'end_turn' } });
}

function permission(id: Id, foreign: boolean) {
  pending = id;
  emit({
    id: permissionId,
    method: 'session/request_permission',
    params: {
      sessionId: foreign ? 'session-Indigo' : sessionId,
      toolCall: {
        toolCallId,
        kind: 'execute',
        rawInput: { command: 'printf fixture' },
      },
      options: [
        { kind: 'allow_always', name: 'Always', optionId: 'always' },
        { kind: 'allow_once', name: 'Once', optionId: 'once' },
        { kind: 'reject_once', name: 'Deny', optionId: 'deny' },
      ],
    },
  });
}

function verifyModel(text: string, received: string) {
  if (received === 'after-rewind') {
    // The conversation goes on from its first answer, and nobody summed it up.
    if (!text.includes(name + ' reply 1') || text.includes(name + ' reply 2')) invalid('history');
    mark('rewound with history');
    return;
  }
  if (received !== 'after-switch' && received !== 'after-mode') {
    if (model.currentValue !== 'selected') invalid('model');
    return;
  }
  const expected = received === 'after-switch' ? 'first' : 'selected';
  if ((expected === 'first' && mode !== 'switch-model') || model.currentValue !== expected)
    invalid('model');
  if (!text.includes('<handoff_summary>') || !text.includes(name + ' reply 2')) invalid('history');
  mark(expected + ' with history');
}

function respond(id: Id, params: Record<string, unknown>) {
  if (params.sessionId !== sessionId) invalid('session');
  if (mode === 'resumable' && effort.currentValue !== 'high') invalid('effort');
  const [{ text }] = prompt.parse(params.prompt);
  turn++;
  const message = turn === 1 ? text.split('\n\n').at(-1) : text;
  const received = z
    .enum([
      'first',
      'second',
      'foreign',
      'permission',
      'after-switch',
      'after-mode',
      'after-rewind',
    ])
    .parse(message?.split('/').at(-1));
  if (message !== name + '/' + received || text.split(message).length !== 2) invalid('prompt');
  verifyModel(text, received);
  mark('prompt ' + received + ' ' + process.pid);
  if (received === 'foreign' || received === 'permission') permission(id, received === 'foreign');
  else finish(id);
}

function answer(id: Id, result: unknown) {
  if (id !== permissionId || pending === undefined) invalid('permission');
  const { outcome } = z
    .object({
      outcome: z.discriminatedUnion('outcome', [
        z.object({ outcome: z.literal('cancelled') }),
        z.object({ outcome: z.literal('selected'), optionId: z.enum(['once', 'always', 'deny']) }),
      ]),
    })
    .parse(result);
  const choice = outcome.outcome === 'selected' ? outcome.optionId : 'cancelled';
  mark('permission ' + choice);
  if (choice === 'once') {
    const update = {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'completed',
    };
    emit({ method: 'session/update', params: { sessionId, update } });
  }
  finish(pending);
  pending = undefined;
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params = {}, result } = request.parse(JSON.parse(line));
  switch (method) {
    case 'initialize':
      initialize(id);
      break;
    case 'session/new':
      open(id, params);
      break;
    case 'session/load':
      if (mode !== 'resumable' || params.sessionId !== sessionId) invalid('load');
      if (realpathSync(z.string().parse(params.cwd)) !== realpathSync(process.cwd()))
        invalid('cwd');
      z.tuple([z.object({ name: z.literal('koda') })]).parse(params.mcpServers);
      mark('load ' + sessionId);
      previousTurns = 1;
      emit({ id, result: { configOptions: configOptions() } });
      break;
    case 'session/set_config_option':
      if (mode === 'resumable' && params.configId === effort.id) {
        if (params.sessionId !== sessionId || params.value !== 'high') invalid('effort');
        effort.currentValue = params.value;
        mark('high');
        emit({ id, result: { configOptions: configOptions() } });
        break;
      }
      if (
        params.sessionId !== sessionId ||
        params.configId !== model.id ||
        params.value !== 'selected'
      )
        invalid('model');
      model.currentValue = params.value;
      mark('selected');
      emit({ id, result: { configOptions: configOptions() } });
      break;
    case 'session/prompt':
      respond(id, params);
      break;
    case undefined:
      answer(id, result);
      break;
    default:
      invalid('method');
  }
}
