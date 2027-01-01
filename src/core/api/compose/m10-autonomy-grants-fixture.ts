import { vi } from 'vitest';
import type { OAuthTransport } from '../../provider-net';
import type { CoreOverrides } from './types';
import { tokenAccount } from './m5-grants-fixture';
import type { Pair } from './m10-autonomy-fixture';

/**
 * A vendor that hands out a grant for a host alone (L16 §5.11). No vendor has a reviewed policy
 * yet, so a release has no such flow; here the port of the flow is a fake one and everything
 * behind it is real. A refresh token works once: a second use of it ends its whole family.
 */

const ISSUER = 'https://issuer.test';
export const MANAGE = `${ISSUER}/manage`;

function gitlab(pathname: string): Response {
  if (pathname === '/api/v4/user') return Response.json({ id: 7, username: 'user', name: 'Work' });
  if (pathname !== '/api/v4/personal_access_tokens/self')
    return new Response(null, { status: 404 });
  return Response.json({
    ...{ user_id: 7, active: true, revoked: false, expires_at: null },
    scopes: ['api', 'read_api', 'read_user'],
  });
}

export function fakeIssuer({ revocation }: { revocation: 'manual' | 'endpoint' }) {
  let count = 0;
  /** Every refresh token that was handed out, with its family. A used one stays known. */
  const tokens = new Map<string, { family: string; used: boolean }>();
  const ended = new Set<string>();
  const asked: string[] = [];
  const issue = (family: string) => {
    const token = `refresh-canary-${(count += 1).toString()}`;
    tokens.set(token, { family, used: false });
    return token;
  };
  const refuse = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  const transport: OAuthTransport = {
    checkOAuth: () => Promise.resolve(),
    async send(request) {
      const { origin, pathname } = new URL(request.url);
      if (origin === 'https://gitlab.com') return gitlab(pathname);
      if (origin !== ISSUER || pathname !== '/token') return new Response(null, { status: 404 });
      const form = new URLSearchParams(await request.text());
      const token = form.get('refresh_token') ?? '';
      asked.push(token);
      const known = tokens.get(token);
      if (!known || ended.has(known.family)) return refuse();
      if (known.used) {
        ended.add(known.family);
        return refuse();
      }
      known.used = true;
      return Response.json({
        ...{ access_token: `access-canary-${(count += 1).toString()}`, token_type: 'Bearer' },
        ...{ expires_in: 3_600, refresh_token: issue(known.family) },
      });
    },
  };
  const connections = {
    transport,
    hostAuthorization: {
      policy: () => ({ revocation, manageUrl: MANAGE, tokenUrl: `${ISSUER}/token` }),
      async start(target, _caller, accept) {
        const refreshToken = issue(`host:${target.hostId}`);
        const grant = {
          ...{ externalId: 'user', issuer: ISSUER, resource: 'https://gitlab.com' },
          ...{ clientId: 'public', refreshToken, accessExpiresAt: 0 },
        };
        await accept(grant, new AbortController().signal);
        return { flowId: 'flow_host' };
      },
      revoke({ refreshToken }) {
        const family = tokens.get(refreshToken)?.family;
        if (family) ended.add(family);
        return Promise.resolve(family !== undefined);
      },
    },
  } satisfies NonNullable<CoreOverrides['connections']>;
  return {
    connections,
    /** What the host asked for, in order. */
    asked: () => [...asked],
    works: (token: string) => {
      const known = tokens.get(token);
      return known !== undefined && !known.used && !ended.has(known.family);
    },
    ended: () => [...ended],
  };
}
export type FakeIssuer = ReturnType<typeof fakeIssuer>;

/** An account of the desktop that was connected with OAuth. No vendor here has that flow. */
export async function connectAccount(h: Pair): Promise<string> {
  const now = h.t.clock.now();
  const id = await tokenAccount(h.t, 'gitlab', 'token-canary');
  const secret = (last: string) => `secret://sec_01ARZ3NDEKTSV4RRFFQ69G5FA${last}`;
  h.t.core.db.write(({ conn }) => {
    conn.prepare('delete from integration_connection_details where account_id = ?').run(id);
    conn
      .prepare(
        `insert into mcp_oauth_clients (id, issuer, method, client_id, redirect_uris_json, created_at)
         values ('oac_01ARZ3NDEKTSV4RRFFQ69G5FAV', ?, 'preregistered', 'public', '[]', ?)`,
      )
      .run(ISSUER, now);
    conn
      .prepare(
        `insert into mcp_oauth_grants (id, integration_account_id, client_id, resource, issuer,
           access_token_ref, refresh_token_ref, token_type, expires_at, status, updated_at)
         values ('ogr_01ARZ3NDEKTSV4RRFFQ69G5FAV', ?, 'oac_01ARZ3NDEKTSV4RRFFQ69G5FAV',
           'https://gitlab.com', ?, ?, ?, 'Bearer', ?, 'valid', ?)`,
      )
      .run(id, ISSUER, secret('A'), secret('B'), now + 86_400_000, now);
    conn
      .prepare(
        `update integration_accounts set grant_id = 'ogr_01ARZ3NDEKTSV4RRFFQ69G5FAV',
           client_id = 'oac_01ARZ3NDEKTSV4RRFFQ69G5FAV', auth_method = 'device', secret_ref = null,
           granted_scopes = 'api read_api read_user', external_id = 'user', name = 'Work',
           expires_at = ? where id = ?`,
      )
      .run(now + 86_400_000, id);
  });
  return id;
}

/** The link ends when the host has written the entry and before its answer arrives. */
export function losePut(h: Pair): void {
  const { db } = h.p.host.core;
  const write = db.write.bind(db);
  const spy = vi.spyOn(db, 'write').mockImplementation(((fn: never) => {
    const value: unknown = write(fn);
    if (db.conn.prepare("select 1 from host_vault where kind = 'integration'").get()) {
      spy.mockRestore();
      h.p.server.link.cut({ refuse: true });
    }
    return value;
  }) as typeof db.write);
}

export const grantRows = (h: Pair) =>
  h.t.db
    .prepare(
      `select id, account_id, status, vault_ref, revoke_secret_ref from integration_host_grants
        order by rowid`,
    )
    .all() as {
    id: string;
    account_id: string | null;
    status: string;
    vault_ref: string;
    revoke_secret_ref: string | null;
  }[];
