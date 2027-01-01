import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { Row } from './rows';
import type { IntegrationHostDeps, HostRegistration } from './ports';
import { unsupported, type Account } from './account';

const field = z.string().min(1).max(8192);
const url = z.url({ protocol: /^https$/ }).refine((raw) => {
  const endpoint = new URL(raw);
  return !endpoint.username && !endpoint.password && !endpoint.hash && !endpoint.search;
});
const registration = z.strictObject({
  externalId: field,
  issuer: url,
  resource: field,
  clientId: field,
  refreshToken: field,
  accessExpiresAt: z.int(),
});
const binding = registration.extend({
  id: field,
  accountId: field,
  hostId: field,
  integrationId: field,
  tokenUrl: url,
  revocation: z.enum(['manual', 'endpoint']),
});

export function policy(deps: IntegrationHostDeps, row: Account) {
  const p = deps.authorization?.policy(row.entry.id);
  if (
    !p ||
    !url.safeParse(p.tokenUrl).success ||
    !row.client ||
    !row.issuer ||
    !row.eligible ||
    !row.hasRefresh ||
    row.oauthStatus !== 'valid'
  )
    unsupported();
  return p;
}
export async function stage(
  deps: IntegrationHostDeps,
  row: Account,
  id: string,
  hostId: string,
  input: HostRegistration,
) {
  const result = registration.safeParse(input);
  if (!result.success) unsupported();
  if (
    result.data.issuer !== row.issuer ||
    result.data.resource !== row.resource ||
    result.data.externalId !== row.external_id ||
    result.data.clientId !== row.client
  )
    throw new KodaError('integrations.account_mismatch');
  const { tokenUrl, revocation } = policy(deps, row);
  const value = {
    ...result.data,
    id,
    accountId: row.accountId,
    hostId,
    integrationId: row.entry.id,
    tokenUrl,
    revocation,
  };
  const {
    value: { ref },
  } = await deps.secrets.api.setSecret(
    {
      kind: 'generic',
      ownerKind: 'host',
      ownerId: id,
      label: 'OAuth',
      value: JSON.stringify(value),
    },
    'system',
  );
  return { secret: ref, revocation };
}
export function open(deps: IntegrationHostDeps, row: Row) {
  if (!row.secret || row.kind !== 'oauth-grant') unsupported();
  const owner = deps.db.conn
    .prepare(
      "SELECT 1 FROM secrets WHERE 'secret://'||id=? AND owner_kind='host' AND owner_id=? AND kind='generic'",
    )
    .get(row.secret, row.id);
  if (!owner) unsupported();
  const value = deps.secrets.store.resolve(row.secret);
  try {
    const b = binding.parse(JSON.parse(value));
    if (
      b.id !== row.id ||
      b.hostId !== row.hostId ||
      b.integrationId !== row.integrationId ||
      b.revocation !== row.revocation ||
      (row.accountId !== null && b.accountId !== row.accountId)
    )
      unsupported();
    return b;
  } catch {
    return unsupported();
  }
}
