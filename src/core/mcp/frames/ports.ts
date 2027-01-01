import type { Client } from '@modelcontextprotocol/client';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type { Blobs } from '../../storage';
import type { McpServerPolicy } from '../ports';
import type { ElicitationDeps } from './elicitation';

export interface Origin {
  serverId: string;
  agentId: string;
  sessionId: string;
  runId: string;
}
export interface McpFrameDeps extends ElicitationDeps {
  blobs: Pick<Blobs, 'put'>;
  readBlob(id: string, limit: number): Promise<Buffer>;
  enabled(): boolean;
  checkFrame?(input: Origin & { toolCallId: string; frameBlobId: string }): void;
  invoke(
    input: Origin & {
      tool: string;
      args: Record<string, unknown>;
      tainted: true;
      toolCallId: string;
      frameBlobId: string;
      configHash: string;
      signal: AbortSignal;
      authorize(): void;
    },
    caller: ConnectionCaller,
  ): Promise<KodaOutputs['mcp']['appToolCall']['value']>;
}
export interface AppInput extends Omit<Origin, 'serverId'> {
  policy: McpServerPolicy;
  client: Client;
  caller: ConnectionCaller;
  resourceUri: string;
  toolCallId: string;
}
