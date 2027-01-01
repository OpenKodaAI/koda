import * as z from 'zod';
import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import type { IntegrationAccountView } from '@koda/contracts/entities/integrations';

const metadata = z.object({
  issuer: z.url({ protocol: /^https$/ }),
  registration_endpoint: z.url({ protocol: /^https$/ }).optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

type Registration = 'dcr' | 'cimd' | 'registered';
function supports(info: z.infer<typeof metadata>, registration: Registration) {
  if (registration === 'registered') return true;
  if (!info.token_endpoint_auth_methods_supported?.includes('none')) return false;
  return registration === 'dcr'
    ? !!info.registration_endpoint
    : !!info.client_id_metadata_document_supported;
}

export function reviewRegistration(
  entry: IntegrationEntry,
  account: IntegrationAccountView,
  registration: Registration,
  document: unknown,
): { account: IntegrationAccountView; action?: 'add-mcp-server' } {
  if (account.method !== 'oauth-mcp') return { account };
  const method = entry.auth.find((m) => m.type === 'oauth-mcp');
  const info = metadata.safeParse(document).data;
  if (
    info &&
    info.issuer === method?.issuer &&
    info.code_challenge_methods_supported.includes('S256') &&
    supports(info, registration)
  )
    return { account };
  return {
    account: {
      ...account,
      status: 'error',
      statusReason: { key: 'integrations.vendor_auth_changed' },
    },
    action: 'add-mcp-server',
  };
}
