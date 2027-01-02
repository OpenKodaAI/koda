import type * as protocol from '@agentclientprotocol/sdk';
import type {
  McpServer,
  InitializeResponse,
  LoadSessionResponse,
  NewSessionResponse,
  ClientContext,
} from '@agentclientprotocol/sdk';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { acpSelects } from '../acp-options';
import { openCalls } from './acp-calls';
import { helper } from './config';
import { decode, signedOut } from './events';
import { MAX_FRAME } from './lines';
import type { Channel, Protocol } from './protocol';
import { record } from './usage';

type Sdk = typeof protocol;

function servers(c: Channel): McpServer[] {
  if (c.oneShot || !c.start.bridge) return [];
  const entry = helper(c.start, c.launch);
  if (!entry) throw new KodaError('runtime.helper_unavailable');
  return [{ name: 'koda', ...entry, env: [] }];
}

/** What an agent that Koda does not know may offer. Its `auto` may mean that nothing is asked. */
const MODES = {
  ask: ['ask', 'default'],
  plan: ['plan'],
  'auto-edit': ['acceptEdits', 'ask', 'default'],
  'full-access': ['acceptEdits', 'auto', 'default'],
};
/** A known program has one mode for each of Koda's. Another one could act without asking (R5912). */
function modeOf({ start, launch }: Channel, values: string[]) {
  const { modes } = launch.session ?? {};
  if (!modes) return MODES[start.permissionMode].find((val) => values.includes(val));
  const mode = modes[start.permissionMode];
  if (mode === undefined || !values.includes(mode))
    throw new KodaError('runtime.blocked_by_policy');
  return mode;
}
function select(c: Channel, category: string, values: string[]) {
  switch (category) {
    case 'mode':
      return modeOf(c, values);
    case 'model':
      return c.start.model.slug;
    case 'thought_level':
      return c.launch.effort ? c.start.model.effort : null;
    default:
      return;
  }
}

/** Set each choice and check the answer. A later choice may not take the model back (R4066). */
async function configure(
  c: Channel,
  agent: ClientContext,
  sessionId: string,
  selects: ReturnType<typeof acpSelects>,
) {
  let current = selects;
  for (const [category, { id, currentValue, values }] of selects) {
    const value = select(c, category, values);
    if (!value || value === currentValue) continue;
    if (id === undefined || !values.includes(value))
      throw new KodaError('runtime.blocked_by_policy');
    const updated = await agent.request('session/set_config_option', {
      sessionId,
      configId: id,
      value,
    });
    current = acpSelects(updated.configOptions);
    if (current.get(category)?.currentValue !== value)
      throw new KodaError('runtime.blocked_by_policy');
  }
  const model = current.get('model');
  if (model && model.currentValue !== c.start.model.slug)
    throw new KodaError('runtime.blocked_by_policy');
}

const ownOptions = z.array(z.object({ id: z.string(), currentValue: z.unknown() }).loose());
const valueOf = (raw: unknown, id: string) =>
  ownOptions.safeParse(raw ?? []).data?.find((option) => option.id === id)?.currentValue;
/** The options of a known program that decide whether it asks. Without them it does not start. */
async function insist(c: Channel, agent: ClientContext, sessionId: string, raw: unknown) {
  for (const [configId, value] of Object.entries(c.launch.session?.options ?? {})) {
    if (valueOf(raw, configId) === value) continue;
    const { configOptions } = await agent.request('session/set_config_option', {
      sessionId,
      configId,
      value,
    });
    if (valueOf(configOptions, configId) !== value)
      throw new KodaError('runtime.blocked_by_policy');
  }
}

/** ACP reserves this code for "Authentication required". The message is vendor text. */
const isAuthRequired = ({ RequestError }: Sdk, error: unknown) =>
  error instanceof RequestError && error.code === -32000;

function connect({ ClientApp, ndJsonStream }: Sdk, c: Channel) {
  const source = c.proc.output[Symbol.asyncIterator]();
  const input = new ReadableStream<Uint8Array>({
    async pull(stream) {
      const data = await source.next();
      if (data.done) stream.close();
      else stream.enqueue(data.value);
    },
  });
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      c.proc.write(chunk);
    },
  });
  const app = new ClientApp();
  const calls = openCalls();
  app.onNotification('session/update', ({ params }) => {
    if (c.id !== params.sessionId) return;
    try {
      const { update } = params;
      const call =
        update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update';
      for (const event of decode('acp', call ? calls.follow(update) : update)) c.emit(event);
    } catch {
      c.fail();
    }
  });
  app.onRequest('session/request_permission', async ({ params }) => {
    const { options } = params;
    const toolCall = calls.whole(params.toolCall);
    const allow =
      !c.oneShot &&
      params.sessionId === c.id &&
      (await c.permit(toolCall.toolCallId, toolCall.kind ?? 'other', toolCall));
    const choice = options.find((o) => o.kind === (allow ? 'allow_once' : 'reject_once'));
    if (!choice || c.interrupted || params.sessionId !== c.id)
      return { outcome: { outcome: 'cancelled' as const } };
    return { outcome: { outcome: 'selected' as const, optionId: choice.optionId } };
  });
  const allowed = [
    'fs/read_text_file',
    'fs/write_text_file',
    'terminal/create',
    'terminal/output',
    'terminal/release',
    'terminal/wait_for_exit',
    'terminal/kill',
    'elicitation/create',
  ];
  app.onRequest('*', async ({ params, requestId, method }) => {
    if (!allowed.includes(method) || c.oneShot || record.parse(params).sessionId !== c.id)
      throw new KodaError('runtime.blocked_by_policy');
    if (method === 'elicitation/create')
      c.emit({ type: 'input.requested', requestId: String(requestId), schema: params });
    const result = await c.client(String(requestId), method, params);
    if (result === false || result === undefined) throw new KodaError('runtime.blocked_by_policy');
    return result;
  });
  return app.connect(ndJsonStream(output, input, { maxMessageBytes: MAX_FRAME }));
}

async function configureSession(
  c: Channel,
  agent: ClientContext,
  sessionId: string,
  session: NewSessionResponse | LoadSessionResponse,
) {
  const selects = acpSelects(session.configOptions);
  await insist(c, agent, sessionId, session.configOptions);
  await configure(c, agent, sessionId, selects);
  if (!selects.has('mode')) {
    const modeId = modeOf(c, session.modes?.availableModes.map((m) => m.id) ?? []);
    if (modeId && modeId !== session.modes?.currentModeId)
      await agent.request('session/set_mode', { sessionId, modeId });
  }
  const old = record.parse(session).models;
  if (old && !selects.has('model') && record.parse(old).currentModelId !== c.start.model.slug)
    await agent.request('session/set_model', { sessionId, modelId: c.start.model.slug });
}
export async function acp(c: Channel): Promise<Protocol> {
  // Only a program that speaks this protocol needs its package, and it has yet to start itself.
  const sdk = await import('@agentclientprotocol/sdk');
  const { PROTOCOL_VERSION } = sdk;
  const conn = connect(sdk, c);
  const agent = conn.agent;
  const capabilities = c.oneShot
    ? {}
    : {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
        elicitation: { form: {} },
      };
  const init = await agent.request<InitializeResponse>('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: capabilities,
  });
  if (init.protocolVersion !== PROTOCOL_VERSION || (c.id && !init.agentCapabilities?.loadSession))
    throw new KodaError('runtime.version_unsupported');
  const { meta } = c.launch.session ?? {};
  const args = { cwd: c.start.cwd, mcpServers: servers(c), ...(meta ? { _meta: meta } : {}) };
  const session = await (
    c.id
      ? agent.request<LoadSessionResponse>('session/load', { ...args, sessionId: c.id })
      : agent.request<NewSessionResponse>('session/new', args)
  ).catch((error: unknown) => {
    throw isAuthRequired(sdk, error) ? new KodaError('provider.cli_signed_out') : error;
  });
  const sessionId = z
    .string()
    .min(1)
    .max(128)
    .parse(c.id ?? record.parse(session).sessionId);
  await configureSession(c, agent, sessionId, session);
  let first = true;
  return {
    id: sessionId,
    async send(message) {
      const text =
        first && c.start.instructions ? c.start.instructions + '\n\n' + message : message;
      first = false;
      void agent
        .request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
        .then((r) => {
          const measured = record.parse(r).usage;
          if (measured) c.report(measured);
          c.complete(
            r.stopReason === 'end_turn'
              ? 'end'
              : r.stopReason === 'cancelled'
                ? 'interrupted'
                : r.stopReason === 'refusal'
                  ? 'refusal'
                  : 'max-steps',
          );
        })
        .catch((error: unknown) => {
          if (!isAuthRequired(sdk, error)) return c.fail();
          c.emit(signedOut());
          c.complete('error');
        });
    },
    async interrupt() {
      await agent.notify('session/cancel', { sessionId });
    },
    async close() {
      conn.close();
    },
  };
}
