import type { ConnectMode } from '@koda/contracts/entities/integrations';
import type { OAuthClients } from '@koda/contracts/integration-clients';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';

export interface IntegrationCatalogueDeps {
  source?: unknown;
  delivery?: 'm5' | 'm6' | 'm7';
  /** Entries that are offered before the milestone of their row. */
  ready?: ReadonlySet<string>;
  /** The apps that this build or this installation registered with a vendor (L16 §5.3.1). */
  clients?: OAuthClients['clients'];
  cliAvailable?(
    binary: 'gh' | 'glab',
    mode: ConnectMode,
    caller: ConnectionCaller,
  ): Promise<boolean>;
}
