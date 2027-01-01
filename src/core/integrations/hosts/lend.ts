import * as z from 'zod';
import type { HostWay } from '@koda/contracts/entities/automations';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import {
  account,
  apiCredential,
  canCopy,
  check,
  connected,
  unsupported,
  type Account,
} from './account';
import type { HostAccount, HostTarget, IntegrationHostDeps } from './ports';
import type { Rows } from './rows';
import { destination, transferable } from './transfer';

/**
 * What of an account may go to a host with a run (L16 §5.11). A token that ends within two hours
 * goes. One without an end goes only with "Allow on hosts". A refresh token, a client secret and
 * the login of a program never do. It is decided when the run is sent, and again for each value.
 *
 * A run that a host begins alone has nobody to lend it a value. It uses a grant that was made for
 * this host, or a copy of a token that has no end and may go there.
 */

const Details = z.object({
  method_index: z.int(),
  fields: z.string().transform((text, ctx) => {
    const parsed = z.record(z.string(), SecretRefSchema).safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
    ctx.addIssue('fields');
    return z.NEVER;
  }),
});
const ID = /^acc_([0-9A-HJKMNP-TV-Z]{26})$/;

/** The values of an account by field. One of a program or of the browser has none of its own. */
export function fieldsOf(deps: Pick<IntegrationHostDeps, 'db'>, accountId: string) {
  const found = Details.optional().parse(
    deps.db.conn
      .prepare(
        `select method_index, fields_json as fields from integration_connection_details
          where account_id = ?`,
      )
      .get(accountId),
  );
  return { method: found?.method_index ?? 0, fields: found?.fields ?? {} };
}

/** An access token has no secret of its own here: its reference is made from the account. */
export function credentialsOf(
  { accountId, grant_id: grantId }: Pick<Account, 'accountId' | 'grant_id'>,
  fields: Record<string, string>,
) {
  const [, ulid] = ID.exec(accountId) ?? [];
  if (grantId !== null) return ulid ? [{ field: 'token', ref: `secret://sec_${ulid}` }] : [];
  return Object.entries(fields).map(([field, ref]) => ({ field, ref }));
}

export function lending(deps: IntegrationHostDeps, rows: Pick<Rows, 'list'>) {
  function read(integrationId: string, accountId: string) {
    const row = account(deps, { id: integrationId, accountId });
    return { row, ...fieldsOf(deps, accountId) };
  }
  function leaves(row: Account): boolean {
    const { oauthExpiry: ends } = row;
    const now = deps.clock.now();
    const fresh = ends !== null && ends <= now ? { ...row, oauthExpiry: now + 1 } : row;
    return (
      ID.test(row.accountId) &&
      // One that is over is replaced here before its value goes.
      transferable({ ...fresh, expires_at: fresh.oauthExpiry ?? row.expires_at }, now) &&
      (row.grant_id === null || (!!row.resource && destination(row) === row.resource))
    );
  }
  const grantOf = (hostId: string, accountId: string) =>
    rows
      .list()
      .find(
        (one) =>
          one.hostId === hostId &&
          one.accountId === accountId &&
          one.kind === 'oauth-grant' &&
          one.status !== 'revoke_owed',
      );

  return {
    /** Undefined for an account that does not work now. */
    describe(integrationId: string, accountId: string, alone?: string): HostAccount | undefined {
      const { row, method, fields } = read(integrationId, accountId);
      if (row.status !== 'connected') return undefined;
      const own = alone === undefined ? undefined : grantOf(alone, accountId);
      const allowed = alone !== undefined && row.allow_on_hosts === 1;
      const goes = alone === undefined ? leaves(row) : canCopy(row) && allowed;
      const { ref, scopes, origins } = (allowed ? apiCredential(row) : undefined) ?? {};
      return {
        ...{ method, label: row.name, externalId: row.external_id },
        ...(row.base_url === null ? {} : { baseUrl: row.base_url }),
        ...(row.region === null ? {} : { region: row.region }),
        credentials: own
          ? [{ field: 'token', ref: own.ref }]
          : goes
            ? credentialsOf(row, fields)
            : [],
        ...(ref ? { api: { ref, scopes: [...(scopes ?? [])], origins: origins ?? [] } } : {}),
      };
    },
    onHost(
      { id: integrationId, accountId, hostId }: HostTarget,
      use: 'tools' | 'events',
    ): { label: string; way: HostWay } {
      const { row } = read(integrationId, accountId);
      const { entry } = row;
      const copied = row.allow_on_hosts === 1 ? 'copy' : 'allow';
      const way = (): HostWay => {
        if (use === 'events') return apiCredential(row) ? copied : 'never';
        // Its tools need software or a page of this computer (R4974).
        if (entry.id === 'postgres' || entry.kind === 'local-mcp') return 'here';
        if (grantOf(hostId, accountId)) return 'grant';
        if (canCopy(row)) return copied;
        return row.eligible && row.grant_id !== null && deps.authorization ? 'sign-in' : 'never';
      };
      return { label: `${row.name} · ${row.handle}`, way: way() };
    },
    apiValue(integrationId: string, accountId: string) {
      const { row } = read(integrationId, accountId);
      connected(row);
      const { ref, origins } = apiCredential(row) ?? unsupported();
      // It goes to a host as it is. The place that it is for travels beside it.
      const [targetOrigin] = origins;
      const value = deps.secrets.store.resolve(ref, targetOrigin ? { targetOrigin } : {});
      return [{ ref, value }];
    },
    async values(
      integrationId: string,
      accountId: string,
      signal: AbortSignal,
    ): Promise<{ ref: string; value: string; expiresAt?: number }[]> {
      const { row, fields } = read(integrationId, accountId);
      connected(row);
      const context = await deps.context(accountId, signal);
      check(signal);
      // It may be a new token with another end, or the person took the consent back meanwhile.
      const { row: latest } = read(integrationId, accountId);
      connected(latest);
      if (latest.grant_id !== row.grant_id || !transferable(latest, deps.clock.now()))
        unsupported();
      const { oauthExpiry: expiresAt } = latest;
      const ends = expiresAt === null ? {} : { expiresAt };
      return credentialsOf(row, fields).map(({ field, ref }) => {
        const value = row.grant_id === null ? context.fields?.[field] : context.token;
        if (value === undefined) unsupported();
        return { ref, value, ...ends };
      });
    },
  };
}
