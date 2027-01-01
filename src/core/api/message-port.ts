import { RPCHandler } from '@orpc/server/message-port';
import type { SupportedMessagePort } from '@orpc/client/message-port';
import type { ClientInfo, Core } from './compose';
import type { RpcContext } from './context';
import { createCallInterceptor } from './interceptor';

export type { SupportedMessagePort };

type ClosablePort = SupportedMessagePort & {
  on?: (event: 'close', listener: () => void) => void;
  addEventListener?: (event: 'close', listener: () => void) => void;
};

/**
 * Serves the router over MessagePorts (desktop clients and main's bridge-internal client, L01
 * §3.1). One handler per Core; each attached port gets its own context. A port that closes ends
 * all its streams (L01 §5.7); the host calls `detach` when main reports `detachClient`. Attach and
 * the first of close/detach are stored as `client.connected` / `client.disconnected` (§3.5).
 */
export function createPortServer(
  core: Pick<Core, 'router' | 'ports' | 'guards' | 'lifecycle' | 'streams' | 'recordClient'>,
) {
  const handler = new RPCHandler<RpcContext>(core.router, {
    clientInterceptors: [
      createCallInterceptor({ ...core.ports, guards: core.guards, lifecycle: core.lifecycle }),
    ],
  });
  const attached = new Map<string, ClientInfo>();
  const gone = (clientId: string): void => {
    core.streams.closeClient(clientId);
    const client = attached.get(clientId);
    if (!client) return;
    attached.delete(clientId);
    core.recordClient('disconnected', client);
  };
  return {
    attach(port: SupportedMessagePort, context: RpcContext): void {
      handler.upgrade(port, { context });
      const client: ClientInfo = {
        clientId: context.clientId,
        principal: context.principal,
        kind: context.principal === 'system' ? 'bridge' : 'desktop',
      };
      attached.set(client.clientId, client);
      core.recordClient('connected', client);
      const closable = port as ClosablePort;
      const closed = (): void => gone(context.clientId);
      if (typeof closable.on === 'function') closable.on('close', closed);
      else closable.addEventListener?.('close', closed);
      const startable = port as { start?: () => void };
      startable.start?.();
    },
    detach(clientId: string): void {
      gone(clientId);
    },
  };
}
