import { readFileSync } from 'node:fs';
import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import {
  OAuthClientsSchema,
  suppliedClient,
  type OAuthClients,
} from '@koda/contracts/integration-clients';
import bundled from '../../../../resources/catalogue/oauth-clients.json';
import { KodaError } from '../../kernel';

type Clients = OAuthClients['clients'];

/**
 * The apps that this build and this installation bring (L16 §5.3.1). The file of the installation
 * wins for each vendor. A build with a broken file does not start. A broken file of a person is
 * reported and left aside, because every other way to connect still works.
 */
export function readClients(
  file: string | undefined,
  report: (error: KodaError) => void = () => {},
  source: unknown = bundled,
): Clients {
  const own = OAuthClientsSchema.safeParse(source, { jitless: true });
  if (!own.success) throw new KodaError('core.invalid_config');
  const { clients } = own.data;
  if (!file) return clients;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return clients;
  }
  try {
    return { ...clients, ...OAuthClientsSchema.parse(JSON.parse(text)).clients };
  } catch {
    report(new KodaError('core.invalid_config'));
    return clients;
  }
}

/** Gives each sign-in that waits for a registered app the id that was supplied for its vendor. */
export function withClients(entries: IntegrationEntry[], clients: Clients): IntegrationEntry[] {
  return entries.map((row) => {
    const client = suppliedClient(clients, row.id);
    if (!client) return row;
    const auth = row.auth.map((method) => {
      const waits =
        method.type === 'oauth-pkce' || method.type === 'device' || method.type === 'oauth-mcp';
      return waits ? { ...method, clientId: client.clientId } : method;
    });
    return { ...row, auth };
  });
}
