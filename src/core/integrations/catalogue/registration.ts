import * as z from 'zod';
import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import type { IntegrationAccountView } from '@koda/contracts/entities/integrations';

const metadata = z.object({
  issuer: z.url({ protocol: /^https$/ }),
  registration_endpoint: z.url({ protocol: /^https$/ }).nullish(),
  client_id_metadata_document_supported: z.boolean().nullish(),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()).nullish(),
});

type Registration = 'dcr' | 'cimd' | 'registered';
function supports(info: z.infer<typeof metadata>, registration: Registration) {
  if (registration === 'registered') return true;
  // A registration can come with a secret (L15 §5.8). A document on the web cannot hold one.
  if (registration === 'dcr') return !!info.registration_endpoint;
  return (
    !!info.client_id_metadata_document_supported &&
    !!info.token_endpoint_auth_methods_supported?.includes('none')
  );
}
/** The issuer of the entry, or a region of the vendor that issues for itself, as Datadog does. */
function knows(entry: IntegrationEntry, bound: string | undefined, issuer: string) {
  const own = [entry.mcp?.url, ...(entry.regions?.map((r) => r.mcpUrl) ?? [])];
  return (
    issuer === bound ||
    own.some((url) => url && URL.parse(url)?.origin === URL.parse(issuer)?.origin)
  );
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
    knows(entry, method?.issuer, info.issuer) &&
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
