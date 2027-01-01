import { Buffer } from 'node:buffer';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { send, vendorNow, withApi } from './http';
import type { AccountEventDeps } from './ports';

/**
 * Jira Cloud over its REST API (L18 §5.7.1). The credential form has one field, so one secret holds
 * the site, the e-mail and the API token (R4281).
 */

const LIMIT = 4 * 1024;
const SITE = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/;
const CredentialSchema = z.strictObject({
  site: z.string().regex(SITE),
  email: z
    .string()
    .max(320)
    .regex(/^[^\s:@]+@[^\s:@]+$/),
  token: z
    .string()
    .min(8)
    .max(2_048)
    .regex(/^[!-~]+$/),
});
export type JiraCredential = z.infer<typeof CredentialSchema>;

/** Throws without a word of the value. */
export function jiraCredential(text: string): JiraCredential {
  try {
    if (Buffer.byteLength(text) <= LIMIT) return CredentialSchema.parse(JSON.parse(text));
  } catch {
    // The reason would name the value.
  }
  throw new KodaError('integrations.api_credential_invalid');
}

/** The host of the one site that the credential of the account goes to. */
export function jiraSite(
  { credentials }: Pick<AccountEventDeps, 'credentials'>,
  accountId: string,
): string {
  if (!credentials.hasApi(accountId)) throw new KodaError('integrations.api_credential_required');
  const [origin, second] = credentials.apiOrigins(accountId);
  if (origin === undefined || second !== undefined || !SITE.test(origin))
    throw new KodaError('integrations.api_credential_invalid');
  return new URL(origin).host;
}

export interface JiraCall {
  method?: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: Readonly<Record<string, string>>;
  json?: unknown;
}

/** One request to the site of the credential and to nowhere else. Null data for a 404. */
export async function jiraRequest(
  deps: Pick<AccountEventDeps, 'transport' | 'clock'>,
  { site, email, token }: JiraCredential,
  { method, path, query, json }: JiraCall,
  signal: AbortSignal,
): Promise<{ data: unknown; now: number }> {
  const { status, data, headers } = await withApi(() =>
    send(
      deps,
      {
        origin: site,
        path,
        query: Object.entries(query ?? {}),
        ...(method ? { method } : {}),
        headers: { authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` },
        ...(json === undefined ? {} : { json }),
        secret: token,
        signal,
      },
      [400, 404, 409, 422],
    ),
  );
  const now = vendorNow(headers, deps.clock.now());
  if (status === 404) return { data: null, now };
  if (status >= 400) throw new KodaError('rpc.invalid_input', { detail: 'the tracker refused it' });
  return { data, now };
}

/** The credential as it is stored now, for its own site only. */
export function storedJira(
  deps: Pick<AccountEventDeps, 'credentials'>,
  accountId: string,
): JiraCredential {
  const origin = `https://${jiraSite(deps, accountId)}`;
  const credential = jiraCredential(deps.credentials.api('jira', accountId, origin));
  deps.credentials.hide(accountId, [credential.email, credential.token]);
  if (credential.site !== origin) throw new KodaError('integrations.api_credential_invalid');
  return credential;
}
