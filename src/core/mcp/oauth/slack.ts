import * as z from 'zod';
import type { ConnectionTransport } from '../../provider-net';
import { parseResponse } from './discovery';

export const slackApi = 'https://slack.com';
const confirmed = z.object({ ok: z.literal(true), revoked: z.literal(true) });

export function slackUserToken(integration: string | null, resource: string) {
  return integration === 'slack' && resource === 'https://mcp.slack.com/mcp';
}

export async function revokeSlackUserToken(
  net: ConnectionTransport,
  token: string,
  signal: AbortSignal,
) {
  // OAuth discovery GETs deliberately drop Authorization. This is a vendor API request.
  const response = await net.send(
    new Request(slackApi + '/api/auth.revoke', {
      signal,
      redirect: 'error',
      headers: { authorization: 'Bearer ' + token },
    }),
    { kind: 'integration', origins: [slackApi] },
  );
  return (await parseResponse(response, confirmed)).revoked;
}
