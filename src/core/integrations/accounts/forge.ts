import { KodaError } from '../../kernel';
import type { Account } from './views';
import type { IntegrationAccountDeps as Deps, AccountManager } from './ports';
import { connected, context } from './credentials';
import { forge } from './destination';
import { same } from './expiry';

type Direction = 'fetch' | 'clone' | 'push';
type Source = Pick<Deps, 'db' | 'clock'>;
type Request = Parameters<AccountManager['getForgeCredential']>[0];

function target(row: Account) {
  const id = row.integration_id;
  const oauth = row.auth_method === 'byo-oauth' || row.auth_method === 'device';
  if (oauth !== (row.grant_id !== null)) return;
  if (id === 'bitbucket') {
    if (row.base_url !== null || !['byo-oauth', 'token'].includes(row.auth_method)) return;
    return {
      host: 'bitbucket.org',
      username: row.auth_method === 'token' ? 'x-bitbucket-api-token-auth' : 'x-token-auth',
    };
  }
  if (!forge(id) || !['token', 'device', 'cli'].includes(row.auth_method)) return;
  const origin = row.base_url ?? 'https://' + id + '.com';
  const base = URL.parse(origin);
  if (!base || base.protocol !== 'https:' || origin !== base.origin) return;
  return { host: base.host, username: id === 'github' ? 'x-access-token' : 'oauth2' };
}
function permits(id: string, list: string, direction: Direction) {
  const scopes = new Set(list.split(/\s+/).filter(Boolean));
  // Some native tokens, including fine-grained GitHub credentials, disclose no scope list.
  if (!scopes.size) return true;
  if (id === 'github') return scopes.has('repo') || scopes.has('public_repo');
  const push = direction === 'push';
  if (id === 'gitlab')
    return (
      scopes.has('api') ||
      scopes.has('write_repository') ||
      (!push && scopes.has('read_repository'))
    );
  if (scopes.has('repository:write')) return true;
  if (scopes.has('repository') && !push) return true;
  return (
    scopes.has('read:repository:bitbucket') && (!push || scopes.has('write:repository:bitbucket'))
  );
}
function valid(d: Source, row: Account, req: Request) {
  return (
    req.protocol === 'https' &&
    target(row)?.host === req.host &&
    (row.expires_at === null || row.expires_at > d.clock.now())
  );
}

export function bindGitAccount(d: Source, req: Request, direction: Direction) {
  const account = connected(d, req.accountId);
  const dest = target(account);
  if (!dest || req.protocol !== 'https' || req.host !== dest.host)
    throw new KodaError('git.credential_host_mismatch');
  const statement = d.db.conn.prepare<[string], { granted_scopes: string }>(
    'SELECT granted_scopes FROM integration_accounts WHERE id=?',
  );
  function check() {
    const row = connected(d, req.accountId);
    if (
      !valid(d, row, req) ||
      row.integration_id !== account.integration_id ||
      row.base_url !== account.base_url ||
      !same(account, row)
    )
      throw new KodaError('integrations.account_expired');
    const scopes = statement.get(req.accountId);
    if (!scopes || !permits(row.integration_id, scopes.granted_scopes, direction))
      throw new KodaError('integrations.scope_missing');
  }
  check();
  return { username: dest.username, id: account.integration_id, check };
}

export async function forgeCredential(d: Deps, req: Request, signal: AbortSignal) {
  const initial = connected(d, req.accountId);
  if (!valid(d, initial, req)) return null;
  const ctx = await context(d, initial, signal);
  const value =
    initial.auth_method === 'cli'
      ? await d.cliToken(initial.integration_id === 'github' ? 'gh' : 'glab', req.host, signal)
      : ctx.token;
  signal.throwIfAborted();
  const row = connected(d, req.accountId);
  if (
    !same(initial, row) ||
    initial.integration_id !== row.integration_id ||
    initial.base_url !== row.base_url ||
    !valid(d, row, req)
  )
    return null;
  return value ?? null;
}
