import {
  Client,
  SdkError,
  SdkErrorCode,
  StreamableHTTPClientTransport,
  UnsupportedProtocolVersionError,
  type ElicitRequestParams,
  type ElicitResult,
  type Root,
  type Transport,
} from '@modelcontextprotocol/client';
import { KodaError, isKodaError, type Clock } from '../../kernel';
import type { McpServerPolicy, McpDialer, McpPeer } from '../ports';
import { supervisedPipe } from './stdio';
import { asEndpoint, boundFetch, type HttpAuthority } from './http';

// 2025-03-26 is the first version with Streamable HTTP, and many vendors still answer with it.
const supported = new Set(['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26']);
const FIRST_START_MS = 60_000;
const DISCOVERY_MS = 3_000;
/** Over HTTP a probe without an answer ends the connection, so a server that wakes up gets longer. */
const HTTP_DISCOVERY_MS = 15_000;
export interface DialerDeps extends HttpAuthority {
  version: string;
  clock: Clock;
  roots?(policy: McpServerPolicy, client: Client): Root[];
  changed?(policy: McpServerPolicy, client: Client): void;
  elicit?(
    policy: McpServerPolicy,
    client: Client,
    params: ElicitRequestParams,
    signal: AbortSignal,
  ): Promise<ElicitResult>;
  closed?(policy: McpServerPolicy, client: Client): void;
}

function failure(error: unknown, signal: AbortSignal, timedOut: boolean) {
  if (timedOut || (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout))
    return new KodaError('mcp.initialize_timeout');
  if (signal.aborted) return new KodaError('rpc.cancelled');
  if (error instanceof UnsupportedProtocolVersionError)
    return new KodaError('mcp.protocol_version_unsupported');
  if (
    error instanceof SdkError &&
    error.code === SdkErrorCode.EraNegotiationFailed &&
    error.cause instanceof KodaError &&
    ['net.timeout', 'net.unreachable', 'mcp.auth_required'].includes(error.cause.code)
  )
    return new KodaError(error.cause.code);
  return new KodaError(isKodaError(error) ? error.code : 'mcp.not_running');
}

function clientFor(deps: DialerDeps, policy: McpServerPolicy, stdio: boolean) {
  const client = new Client(
    { name: 'koda', version: deps.version },
    {
      capabilities: {
        elicitation: { form: {}, url: {} },
        ...(stdio ? { roots: { listChanged: true } } : {}),
      },
      versionNegotiation: {
        mode: 'auto',
        probe: { timeoutMs: stdio ? DISCOVERY_MS : HTTP_DISCOVERY_MS },
      },
      logger: {},
    },
  );
  if (stdio)
    client.setRequestHandler('roots/list', () => ({ roots: deps.roots?.(policy, client) ?? [] }));
  client.setRequestHandler('elicitation/create', async (request, ctx) => {
    if (!deps.elicit) return { action: 'cancel' as const };
    return deps.elicit(policy, client, request.params, ctx.mcpReq.signal);
  });
  client.setNotificationHandler('notifications/tools/list_changed', () =>
    deps.changed?.(policy, client),
  );
  client.onclose = () => deps.closed?.(policy, client);
  return client;
}

async function open(
  deps: DialerDeps,
  client: Client,
  transport: Transport,
  signal: AbortSignal,
): Promise<McpPeer> {
  const timeout = new AbortController();
  const stop = deps.clock.setTimer(FIRST_START_MS, () => timeout.abort());
  try {
    signal.throwIfAborted();
    await client.connect(transport, {
      timeout: FIRST_START_MS,
      signal: AbortSignal.any([signal, timeout.signal]),
    });
    const protocolVersion = client.getNegotiatedProtocolVersion();
    if (!protocolVersion || !supported.has(protocolVersion))
      throw new KodaError('mcp.protocol_version_unsupported');
    return { client, protocolVersion, close: () => client.close() };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw failure(error, signal, timeout.signal.aborted);
  } finally {
    stop();
  }
}
export function createMcpDialer(deps: DialerDeps): McpDialer {
  return {
    async connect(policy, endpoint, signal) {
      const client = clientFor(deps, policy, endpoint.transport === 'stdio');
      const wire =
        endpoint.transport === 'stdio'
          ? supervisedPipe(endpoint.child)
          : new StreamableHTTPClientTransport(asEndpoint(endpoint.url), {
              fetch: boundFetch(deps, policy, endpoint),
            });
      return open(deps, client, wire, signal);
    },
  };
}
