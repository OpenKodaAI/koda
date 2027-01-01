import type { Clock } from '../../kernel';
import type { KodaPorts } from '../guarded';
import type { HostResolver } from '../egress';
import type { PostgresOptions } from '@koda/contracts/entities/integrations';

export interface PostgresDeps {
  clock: Clock;
  kodaPorts: KodaPorts;
  resolver?: HostResolver;
  ca?: string;
}
export interface PostgresConnection {
  host: string;
  port: number;
  user: string;
  database: string;
  password: string;
  tls: NonNullable<PostgresOptions['tls']>;
  timeoutSeconds: number;
}
export interface SqlCommand {
  text: string;
  values: string[];
  write: boolean;
}
export interface SqlSink<T> {
  add(names: string[], rows: unknown): void;
  /** Counts rows that were received but not kept. */
  skip(rows: number): void;
  /** True once a row was left out, so later rows cannot be part of the result. */
  full(): boolean;
  /** `complete` is false when reading stopped before the last row. */
  finish(count: number | null, complete: boolean): T;
}
export interface PgRequest<T> {
  accountId: string;
  generation: string;
  connection: PostgresConnection;
  command: SqlCommand;
  sink: SqlSink<T>;
  signal?: AbortSignal | undefined;
  guard(): void;
  fresh?: boolean;
}
