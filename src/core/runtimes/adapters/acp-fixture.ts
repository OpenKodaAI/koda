import { onTestFinished } from 'vitest';
import { fixture } from './fixture';
import { createExternalRuntimes } from './index';

type Reply = { result: unknown } | { error: { code: number; message: string } };
type Answer = (method: string, params: Record<string, unknown>) => Reply | undefined;

/** An ACP peer that answers each request from a table. */
export function agent(answer: Answer) {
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
export const values = (...names: string[]) => names.map((value) => ({ value, name: value }));
export interface Option {
  id: string;
  category?: string;
  type?: string;
  currentValue: unknown;
  options?: unknown;
}
/** Applies every accepted choice. `after` lets one choice change another option. */
export function configurable(options: Option[], after?: (id: string) => void): Answer {
  return (method, params) => {
    if (method === 'session/new') return { result: { sessionId: 'sid', configOptions: options } };
    const option = options.find((o) => o.id === params.configId);
    if (method !== 'session/set_config_option' || !option) return;
    option.currentValue = params.value;
    after?.(option.id);
    return { result: { configOptions: options } };
  };
}
