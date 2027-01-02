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
/** How a client that the vendor registered may show itself: in the open, or with the secret it got. */
const registrable = new Set(['none', 'client_secret_basic', 'client_secret_post']);
function supports(info: z.infer<typeof metadata>, registration: Registration) {
  if (registration === 'registered') return true;
  const methods = info.token_endpoint_auth_methods_supported;
  if (registration === 'dcr')
    return !!info.registration_endpoint && !!methods?.some((method) => registrable.has(method));
  return !!methods?.includes('none') && !!info.client_id_metadata_document_supported;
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
