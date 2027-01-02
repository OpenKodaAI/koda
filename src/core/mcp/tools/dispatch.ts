import { ProtocolError, type Client, type CallToolResult } from '@modelcontextprotocol/client';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import { createConcurrencyLimiter } from '../../provider-net';
import { KodaError, type Clock } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import type { Db } from '../../db';
import type { InternalMcpCall, McpLauncher, McpServerPolicy } from '../ports';
import type { Operation, Request } from '../protocol/requests';
import type { createSessionRoots } from '../protocol/roots';
import {
  entries,
  namespace,
  readServer,
  type Observed,
  type PolicyClasses,
  type ServerRow,
} from './records';
import { visibleTo } from './definition';
import { createInternalBudget } from './budget';

type Args = Record<string, unknown>;
interface Routing {
  accountId: string;
  integrationId: string;
  agentId?: string | undefined;
  runId?: string | undefined;
  tool: string;
}
export interface DispatchDeps {
  db: Db;
  clock: Clock;
  policy: PolicyClasses;
  request: Request;
  redactor: Pick<SecretRedactor, 'redactValue' | 'containsSecret'>;
  launcher(): Pick<McpLauncher, 'acquire'>;
  current(policy: McpServerPolicy, client: Client): boolean;
  roots: ReturnType<typeof createSessionRoots>;
  withActivity<T>(
    route: Routing,
    call: () => Promise<T>,
    succeeded?: (value: T) => boolean,
  ): Promise<T>;
  checkAccount(id: string, tool: string, hash: string, purpose: string): void;
}
export interface Call {
  id: string;
  name: string;
  hash: string;
  args: Args;
  signal?: AbortSignal | undefined;
  actor?: (Operation & { agentId: string; workingRoot: string; hostId: string | null }) | undefined;
  guard(server: ServerRow, row: Observed): void;
  after?(policy: McpServerPolicy, client: Client, result: CallToolResult): Promise<void>;
}

export function activeTool(db: Db, policy: PolicyClasses, id: string, name: string) {
  const server = readServer(db, id);
  if (!server.enabled || server.config_hash !== server.consented_hash)
    throw new KodaError('mcp.not_running');
  const row = entries(db, id, namespace(server, policy)).find((t) => t.tool.name === name);
  if (!row?.enabled || row.state !== 'approved' || row.hash !== row.approvedHash)
    throw new KodaError('mcp.tool_changed');
  return { server, row };
}
/** Whether a tool takes these arguments. It throws for a schema that cannot be read. */
export function takes(schema: Readonly<Record<string, unknown>>, args: Args): boolean {
  const json = schema as Observed['tool']['inputSchema'];
  return new AjvJsonSchemaValidator().getValidator(json)(args).valid;
}
function validate(row: Observed, args: Args) {
  try {
    if (takes(row.tool.inputSchema, args)) return;
  } catch {
    throw new KodaError('mcp.invalid_config');
  }
  throw new KodaError('tool.invalid_input');
}
/** The deadline of `request` ends a call. The timer of the SDK would run while the person answers. */
const NO_LIMIT = 24 * 60 * 60_000;

/** A server may refuse a call with an error of the protocol. It did answer, so the model reads it. */
function refused(error: unknown): CallToolResult {
  if (!(error instanceof ProtocolError)) throw error;
  return { isError: true, content: [{ type: 'text', text: error.message }] };
}
function refuse(): never {
  throw new KodaError('mcp.internal_call_refused');
}
function resolve(db: Db, input: InternalMcpCall) {
  if ('serverId' in input) return input.serverId;
  const rows = db.conn
    .prepare<[string], { id: string }>(
      `SELECT id FROM mcp_servers WHERE enabled=1 AND
    origin='integration' AND integration_account_id=? LIMIT 2`,
    )
    .all(input.integrationAccountId);
  if (rows.length !== 1 || !rows[0]) refuse();
  return rows[0].id;
}
export function createDispatch(d: DispatchDeps) {
  const limits = createConcurrencyLimiter(d.clock);
  const budget = createInternalBudget(d.clock);
  function checked(call: Call) {
    const { server, row } = activeTool(d.db, d.policy, call.id, call.name);
    if (row.hash !== call.hash) throw new KodaError('mcp.tool_changed');
    call.guard(server, row);
    return { server, row };
  }
  async function live(call: Call, expected: ServerRow, policy: McpServerPolicy, client: Client) {
    const { server } = checked(call);
    if (
      server.config_hash !== expected.config_hash ||
      server.config_hash !== policy.configHash ||
      server.integration_account_id !== (policy.accountId ?? null) ||
      server.id !== policy.serverId ||
      !d.current(policy, client)
    )
      throw new KodaError('mcp.tool_changed');
    const release =
      // A folder of another computer says nothing to a server.
      call.actor && server.transport === 'stdio' && server.host_id === call.actor.hostId
        ? d.roots.hold(client, call.actor.workingRoot, server.host_id !== null)
        : undefined;
    try {
      const value = await d.request(
        client,
        (peer, signal) =>
          peer
            .callTool({ name: call.name, arguments: call.args }, { signal, timeout: NO_LIMIT })
            .catch(refused),
        { signal: call.signal, timeout: policy.callTimeoutMs, operation: call.actor },
      );
      const result = d.redactor.redactValue(value);
      if (call.after) await call.after(policy, client, result);
      return result;
    } finally {
      release?.();
    }
  }
  async function call(input: Call) {
    const { server, row } = checked(input);
    validate(row, input.args);
    const slot = await limits.acquire(input.id, server.concurrency, input.signal);
    try {
      checked(input);
      const invoke = async () => {
        const lease = await d
          .launcher()
          .acquire(server.id, 'use', input.signal)
          .catch((error: unknown) => {
            if (input.signal?.aborted) throw new KodaError('rpc.cancelled');
            throw error;
          });
        try {
          return await live(input, server, lease.policy, lease.peer.client);
        } finally {
          lease.release();
        }
      };
      if (!server.integration_id || !server.integration_account_id) return await invoke();
      return await d.withActivity(
        {
          tool: input.name,
          accountId: server.integration_account_id,
          integrationId: server.integration_id,
          agentId: input.actor?.agentId,
          runId: input.actor?.runId,
        },
        invoke,
        (result) => result.isError !== true,
      );
    } finally {
      slot.release();
    }
  }
  async function callInternal(input: InternalMcpCall) {
    const id = resolve(d.db, input);
    const { server, row } = activeTool(d.db, d.policy, id, input.tool);
    const guard = (now: ServerRow, actual: Observed) => {
      if (
        !visibleTo(actual.tool, 'model') ||
        actual.risk.some((c) => c !== 'read' && c !== 'network')
      )
        refuse();
      if (
        now.config_hash !== server.config_hash ||
        now.integration_account_id !== server.integration_account_id
      )
        refuse();
      if (now.integration_account_id)
        d.checkAccount(now.integration_account_id, input.tool, row.hash, input.purpose);
    };
    guard(server, row);
    await budget(server.id, server.integration_account_id, input.signal);
    return call({
      id,
      name: input.tool,
      hash: row.hash,
      args: input.args,
      signal: input.signal,
      guard,
    });
  }
  return { call, callInternal };
}
