import type { ConnectMode } from '@koda/contracts/entities/integrations';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';

export interface IntegrationCatalogueDeps {
  source?: unknown;
  delivery?: 'm5' | 'm6' | 'm7';
  /** Entries that are offered before the milestone of their row. */
  ready?: ReadonlySet<string>;
  cliAvailable?(
    binary: 'gh' | 'glab',
    mode: ConnectMode,
    caller: ConnectionCaller,
  ): Promise<boolean>;
}
