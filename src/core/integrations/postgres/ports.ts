import type { PostgresConnection as Connection } from '../../provider-net';
export type { PostgresConnection as Connection, PostgresDeps } from '../../provider-net';
import type { AccountContext } from '../accounts/ports';
import type { NativeDefinition, NativeResult } from '../native/ports';
import type { IntegrationIdentity } from '../ports';
export interface PostgresContext {
  connection: Connection;
  generation: string;
  authorize(scope: 'select' | 'write' | 'identity'): void;
  redact(value: string): string;
}
export interface PostgresConnector {
  definitions(): NativeDefinition[];
  identity(ctx: AccountContext): Promise<IntegrationIdentity & { roleCanWrite: boolean | null }>;
  execute(
    ctx: AccountContext,
    name: string,
    args: unknown,
    guard: () => void,
  ): Promise<NativeResult>;
  retire(accountId: string): void;
  close(): void;
}
