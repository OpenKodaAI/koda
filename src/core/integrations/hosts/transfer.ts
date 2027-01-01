import * as z from 'zod';
import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../../kernel';
import {
  account,
  canCopy,
  check,
  connected,
  forbidden,
  unsupported,
  type Account,
} from './account';
import type { HostDelivery, HostRoute, HostRun, HostTarget, IntegrationHostDeps } from './ports';

const status = z.strictObject({
  hostId: idSchema('hst'),
  encrypted: z.literal(true),
  online: z.boolean(),
  installed: z.boolean(),
  scope: z.array(idSchema('aut')),
  vault: z.enum(['ready', 'orphan_deleted', 'key_file_insecure', 'host_key_mismatch']),
});
export function inspect(
  deps: IntegrationHostDeps,
  target: Pick<HostTarget, 'hostId'>,
  refs: readonly string[] = [],
) {
  if (target.hostId === 'hst_local') forbidden();
  const result = status.safeParse(deps.link?.inspect(target.hostId, refs));
  if (!result.success || result.data.hostId !== target.hostId)
    throw new KodaError('host.autonomy_not_installed');
  return result.data;
}
export async function deliver(
  deps: IntegrationHostDeps,
  hostId: string,
  payload: HostDelivery,
  signal: AbortSignal,
) {
  check(signal);
  try {
    const ack = await deps.link?.send(hostId, payload, signal);
    return z.strictObject({ ok: z.literal(true) }).safeParse(ack).success;
  } catch {
    return false;
  }
}
export function destination(row: Account) {
  const { entry } = row;
  if (entry.kind === 'remote-mcp')
    return entry.regions?.find((r) => r.mcpUrl === row.resource)?.mcpUrl ?? entry.mcp?.url;
  return nativeDestination(row);
}
function nativeDestination(row: Account) {
  const { entry } = row;
  const native = entry.native?.apiHosts;
  if (row.resource) {
    const parsed = z.url({ protocol: /^https$/ }).safeParse(row.resource);
    if (!parsed.success || !native?.includes(new URL(parsed.data).host)) return;
    return parsed.data;
  }
  const host = native?.[0];
  return host ? 'https://' + host : undefined;
}
export async function credential(deps: IntegrationHostDeps, row: Account, signal: AbortSignal) {
  check(signal);
  const url = destination(row);
  if (row.grant_id) {
    if (!url || url !== row.resource || !deps.headers || row.oauthStatus !== 'valid') unsupported();
    const headers = await deps.headers(
      { owner: { accountId: row.accountId }, resource: url },
      signal,
    );
    const value = headers.get('authorization')?.match(/^Bearer ([^\s]+)$/)?.[1];
    if (!value) unsupported();
    return value;
  }
  if (!row.secret_ref || !canCopy(row)) unsupported();
  // A token of an integration that also has an MCP server is bound to its API, not to that server.
  const { token, fields } = await deps.context(row.accountId, signal);
  const value = token ?? Object.values(fields ?? {})[0];
  if (value === undefined) unsupported();
  return value;
}
export function transferable(row: Account, now: number) {
  if (!row.eligible || row.auth_method === 'client-credentials') return false;
  if (canCopy(row)) return row.allow_on_hosts === 1;
  if (
    !row.grant_id ||
    !row.oauthExpiry ||
    row.oauthExpiry !== row.expires_at ||
    row.oauthStatus !== 'valid'
  )
    return false;
  if (row.oauthExpiry <= now) throw new KodaError('host.credential_expired');
  return row.oauthExpiry - now <= 2 * 60 * 60 * 1000;
}
export async function route(
  deps: IntegrationHostDeps,
  run: HostRun,
  signal: AbortSignal,
): Promise<HostRoute> {
  function current() {
    check(signal);
    if (!deps.runAccess?.(run)) forbidden();
    const row = account(deps, run);
    connected(row);
    return row;
  }
  const row = current();
  if (!transferable(row, deps.clock.now())) return { via: 'home' };
  if (!inspect(deps, run).online) throw new KodaError('host.credential_expired');
  const value = await credential(deps, row, signal);
  const latest = current();
  if (
    row.generation !== latest.generation ||
    !transferable(latest, deps.clock.now()) ||
    !inspect(deps, run).online
  )
    forbidden();
  const ref = 'integration:' + run.accountId;
  const expiry = latest.expires_at === null ? {} : { expiresAt: latest.expires_at };
  const ack = await deliver(
    deps,
    run.hostId,
    {
      method: 'hostlink.runs.credentials',
      input: { runId: run.runId, credentials: [{ ref, kind: 'integration', value, ...expiry }] },
    },
    signal,
  );
  check(signal);
  if (!ack) throw new KodaError('host.credential_expired');
  return { via: 'host', ref };
}
