import {
  McpConfigSchema,
  McpServerDetailsSchema,
  type McpServerView,
  type McpConsentSummary,
} from '@koda/contracts/entities/mcp';
import { mcpLaunchLabel, missingMcpValues } from '@koda/contracts/mcp-settings';
import type { Server, Store } from './records';
import { runsShell } from './review';

const mask = '•••';
export function masked(s: Server) {
  const { urlMissing, urlRef, ...c } = s.config;
  const secretUrl = Boolean(urlMissing || urlRef);
  return McpConfigSchema.parse({
    ...c,
    secretUrl,
    missingUrl: urlMissing,
    missingArgs: c.args.flatMap((a, i) => (typeof a === 'string' || a.ref ? [] : [i])),
    url: secretUrl ? c.url + '/' + mask : c.url,
    args: c.args.map((a) => (typeof a === 'string' ? a : mask)),
    secretArgs: c.args.flatMap((a, i) => (typeof a === 'string' ? [] : [i])),
    env: c.env.map((e) => ({ key: e.key, set: Boolean(e.ref) })),
    headers: c.headers.map((h) => ({ name: h.name, set: Boolean(h.ref) })),
  });
}
export function summary(s: Server): McpConsentSummary {
  const c = masked(s);
  const launch = c.launch;
  const args = c.args.map((a) => JSON.stringify(a));
  const command = launch ? mcpLaunchLabel(launch) : '';
  const endpoint = c.url ?? [command, ...args].join(' ');
  const statements = [];
  if (c.transport === 'stdio' && !c.sandbox) statements.push({ key: 'mcp.consent.unsandboxed' });
  if (launch?.kind === 'binary' && runsShell(command, c.args))
    statements.push({ key: 'mcp.consent.runs_shell' });
  if (c.runInstallScripts) statements.push({ key: 'mcp.consent.install_scripts' });
  if (missingMcpValues(c)) statements.push({ key: 'mcp.consent.missing_value' });
  return {
    endpoint,
    statements,
    host: c.hostId,
    cwd: c.cwd,
    envKeys: c.env.map((e) => e.key),
    sandboxed: s.config.sandbox,
    sandboxHosts: s.config.sandboxHosts,
    appOrigins: s.config.appOrigins,
    integrity: s.pins.integrity,
    lockHash: s.pins.lockHash,
    lockedDependencies: s.pins.lockedDependencies,
    authOrigins: s.origins,
    files: s.pins.files,
  };
}
export type State = Pick<McpServerView, 'status' | 'attention' | 'error'>;
function needsAuth(d: Pick<Store, 'db'>, s: Server) {
  if (s.config.authKind !== 'oauth') return false;
  return !d.db.conn
    .prepare(
      `SELECT 1 FROM mcp_oauth_grants WHERE (server_id=? OR integration_account_id=?) AND status IN ('valid','refreshing')`,
    )
    .get(s.id, s.accountId ?? null);
}
export function serverView(
  d: Pick<Store, 'db'>,
  s: Server,
  state: State = { status: 'stopped' },
): McpServerView {
  const c = masked(s);
  const consentSummary = summary(s);
  const rows = d.db.conn
    .prepare(
      "SELECT name,state,(state='approved' AND user_enabled=1 AND approved_hash=def_hash) AS available FROM mcp_tools WHERE server_id=? AND state<>'removed' ORDER BY name LIMIT 200",
    )
    .all(s.id) as { name: string; state: string; available: number }[];
  const tools = rows.filter((r) => r.available).map((r) => r.name);
  const attention =
    s.accepted !== s.hash
      ? 'consent'
      : needsAuth(d, s)
        ? 'auth'
        : (state.attention ??
          (rows.some((r) => r.state === 'changed') ? 'tools-changed' : undefined));
  return {
    id: s.id,
    name: c.name,
    transport: c.transport,
    enabled: s.enabled,
    origin: s.origin,
    scope: c.scope,
    accountId: s.accountId,
    configHash: s.hash,
    sandboxed: s.config.sandbox,
    env: c.env,
    endpoint: consentSummary.endpoint,
    consentSummary,
    tools,
    toolCount: tools.length,
    ...state,
    attention,
  };
}
export function serverDetails(d: Pick<Store, 'db'>, s: Server, state?: State) {
  return McpServerDetailsSchema.parse({ ...serverView(d, s, state), config: masked(s) });
}
