import { expect, it, onTestFinished } from 'vitest';
import { all, fixture } from './fixture';
import { createExternalRuntimes } from './index';

type Reply = { result: unknown } | { error: { code: number; message: string } };
type Answer = (method: string, params: Record<string, unknown>) => Reply | undefined;

/** An ACP peer that answers each request from a table. */
function agent(answer: Answer) {
  const f = fixture();
  const [peer] = f.peers;
  f.launch.helper = { command: 'koda-hook', args: ['--socket', 'bridge.sock'] };
  f.launch.argv = ['agent'];
  f.launch.mediation = 'acp';
  f.start.installation = 'grok';
  const calls: [string, unknown][] = [];
  peer.input.mockImplementation((message) => {
    const { id, method, params } = message as {
      id: number;
      method: string;
      params: Record<string, unknown>;
    };
    if (method === 'initialize')
      return void peer.emit({
        jsonrpc: '2.0',
        id,
        result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] },
      });
    calls.push([method, params.value ?? params.modelId ?? params.modeId]);
    peer.emit({ jsonrpc: '2.0', id, ...(answer(method, params) ?? { result: {} }) });
  });
  const registry = createExternalRuntimes(f.deps);
  onTestFinished(() => registry.close());
  return { ...f, calls, runtime: registry.select('grok') };
}
const signIn = { error: { code: -32000, message: 'private diagnostics' } };

it('L05 §5.4 R4065: an ACP agent that asks for sign-in during a turn reports a signed-out login', async () => {
  const { runtime, start, turn } = agent((method) =>
    method === 'session/prompt' ? signIn : { result: { sessionId: 'sid' } },
  );
  const handle = await runtime.start(start);
  await runtime.send(handle, turn);
  const events = await all(runtime.events(handle));
  expect(events).toMatchObject([
    { type: 'turn.started' },
    { type: 'runtime.error', error: { code: 'provider.cli_signed_out' } },
    { type: 'turn.completed', stopReason: 'error' },
  ]);
  expect(JSON.stringify(events)).not.toContain('private diagnostics');
});

it('L05 §5.4 R4065: an ACP agent that asks for sign-in to open a session is signed out', async () => {
  const { runtime, start } = agent(() => signIn);
  await expect(runtime.start(start)).rejects.toMatchObject({ code: 'provider.cli_signed_out' });
});

it('L05 §5.4 R4065: another ACP request error stays a protocol failure', async () => {
  const { runtime, start } = agent(() => ({ error: { code: -32603, message: 'Internal' } }));
  await expect(runtime.start(start)).rejects.toMatchObject({ code: 'runtime.protocol_error' });
});

const values = (...names: string[]) => names.map((value) => ({ value, name: value }));
interface Option {
  id: string;
  category?: string;
  type?: string;
  currentValue: unknown;
  options?: unknown;
}
/** Applies every accepted choice. `after` lets one choice change another option. */
function configurable(options: Option[], after?: (id: string) => void): Answer {
  return (method, params) => {
    if (method === 'session/new') return { result: { sessionId: 'sid', configOptions: options } };
    const option = options.find((o) => o.id === params.configId);
    if (method !== 'session/set_config_option' || !option) return;
    option.currentValue = params.value;
    after?.(option.id);
    return { result: { configOptions: options } };
  };
}

it('L05 §5.6 R4066: a model option without a type is set, as the probe lists it', async () => {
  const option = { id: 'm', category: 'model', currentValue: 'y', options: values('x', 'y') };
  const { runtime, start, calls } = agent(configurable([option]));
  await runtime.start(start);
  expect(calls).toContainEqual(['session/set_config_option', 'x']);
});

it('L05 §5.6 R4066: a null or unreadable list in an unrelated option does not stop the session', async () => {
  const { runtime, start } = agent(
    configurable([
      { id: 'theme', type: 'select', currentValue: 'dark', options: null },
      { id: 'other', category: 'vendor', type: 'select', currentValue: 1, options: [{ id: 1 }] },
      { id: 'level', category: 'thought_level', type: 'select', currentValue: '', options: null },
      { id: 'm', category: 'model', type: 'select', currentValue: 'x', options: values('x', 'y') },
    ]),
  );
  await expect(runtime.start(start)).resolves.toBeTruthy();
});

it('L05 §5.6 R4066: a switch named like the model does not hide the older model list', async () => {
  const { runtime, start, calls } = agent((method) =>
    method === 'session/new'
      ? {
          result: {
            sessionId: 'sid',
            models: {
              currentModelId: 'y',
              availableModels: ['x', 'y'].map((modelId) => ({ modelId, name: modelId })),
            },
            configOptions: [{ id: 'm', category: 'model', type: 'boolean', currentValue: true }],
          },
        }
      : undefined,
  );
  await runtime.start(start);
  expect(calls).toContainEqual(['session/set_model', 'x']);
});

it('L05 §5.6 R4066: a later choice that resets the model stops the session', async () => {
  const model = { id: 'm', category: 'model', currentValue: 'y', options: values('x', 'y') };
  const level = {
    id: 'e',
    category: 'thought_level',
    currentValue: 'low',
    options: values('low', 'high'),
  };
  const { runtime, start, launch } = agent(
    configurable([model, level], (id) => {
      if (id === 'e') model.currentValue = 'y';
    }),
  );
  launch.effort = true;
  start.model.effort = 'high';
  await expect(runtime.start(start)).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
});
