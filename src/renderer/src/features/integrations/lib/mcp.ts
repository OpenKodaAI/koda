import { isId, type InputOf, type OutputOf } from '@/services';
import { LOCAL_HOST } from '@/features/hosts';
import { limitTexts, limitsValid, limitValues, type LimitTexts } from './mcp-limits';

type Config = OutputOf<'mcp.getServer'>['config'];
type Payload = InputOf<'mcp.testDraft'>['draft'];
export type McpTestResult = OutputOf<'mcp.testDraft'>['value'];
export type McpTransport = Config['transport'];
type Launch = NonNullable<Config['launch']>;
export interface SecretRow {
  id: number;
  key: string;
  set: boolean;
}
export interface ArgRow {
  id: number;
  text: string;
  secret: boolean;
  set?: boolean;
}
export interface McpDraft extends LimitTexts {
  name: string;
  transport: McpTransport;
  kind: Launch['kind'];
  version: string;
  command: string;
  bin: string;
  digest: string;
  args: ArgRow[];
  scope: Payload['scope'];
  url: string;
  secretUrl: boolean;
  urlSet: boolean;
  authKind: NonNullable<Config['authKind']>;
  sandbox: boolean;
  env: SecretRow[];
  headers: SecretRow[];
  registryRef?: string;
  cwd: string;
  /** Where it runs (L15 §5.15). `hst_local` is this computer. */
  hostId: string;
  /** What a sandbox or a container may reach. */
  sandboxHosts: string[];
  appOrigins: string[];
  runInstallScripts: boolean;
  autoAcceptToolChanges: boolean;
}

export function emptyDraft(): McpDraft {
  return {
    name: '',
    transport: 'stdio',
    kind: 'binary',
    version: '',
    command: '',
    bin: '',
    digest: '',
    args: [],
    scope: { kind: 'workspace' },
    url: '',
    secretUrl: false,
    urlSet: false,
    authKind: 'none',
    sandbox: false,
    env: [{ id: 0, key: '', set: false }],
    headers: [],
    cwd: '',
    hostId: LOCAL_HOST,
    sandboxHosts: [],
    appOrigins: [],
    runInstallScripts: false,
    autoAcceptToolChanges: false,
    ...limitTexts({}),
  };
}

function launchFields(launch: Config['launch']) {
  if (!launch) return {};
  if (launch.kind === 'binary') return { kind: launch.kind, command: launch.command };
  return {
    kind: launch.kind,
    command: launch.name,
    version: launch.version ?? '',
    digest: launch.kind === 'oci' ? (launch.digest ?? '') : '',
    bin: launch.kind === 'oci' ? '' : (launch.bin ?? ''),
  };
}
export function draftFromConfig(config: Config): McpDraft {
  const launch = config.launch;
  return {
    ...emptyDraft(),
    name: config.name,
    transport: config.transport,
    scope: config.scope,
    ...launchFields(launch),
    cwd: config.cwd ?? '',
    sandbox: config.sandbox ?? false,
    hostId: config.hostId ?? LOCAL_HOST,
    sandboxHosts: config.sandboxHosts ?? [],
    appOrigins: config.appOrigins ?? [],
    runInstallScripts: config.runInstallScripts ?? false,
    autoAcceptToolChanges: config.autoAcceptToolChanges ?? false,
    ...limitTexts(config),
    registryRef: config.registryRef,
    authKind: config.authKind ?? 'none',
    url: config.secretUrl ? '' : (config.url ?? ''),
    secretUrl: config.secretUrl,
    urlSet: config.secretUrl && !config.missingUrl,
    args: config.args.map((text, id) =>
      config.secretArgs.includes(id)
        ? { id, text: '', secret: true, set: !config.missingArgs?.includes(id) }
        : { id, text, secret: false },
    ),
    env: config.env.map((row, id) => ({ ...row, id })),
    headers: config.headers.map(({ name, set }, id) => ({ key: name, set, id })),
  };
}
export function isValidServerName(name: string) {
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(name.trim());
}
export function isValidUrl(url: string) {
  try {
    const parsed = new URL(url);
    return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}
export function isDraftComplete(draft: McpDraft) {
  if (!isValidServerName(draft.name)) return false;
  if (!limitsValid(draft)) return false;
  if (draft.scope.kind === 'agent' && !isId('agt', draft.scope.id)) return false;
  if (draft.scope.kind === 'project' && !isId('rep', draft.scope.id)) return false;
  return draft.transport === 'stdio'
    ? !!draft.command.trim()
    : draft.secretUrl || isValidUrl(draft.url);
}
/** Only packages have scripts that run while they are installed. */
export const isPackage = (kind: McpDraft['kind']) => kind === 'npm' || kind === 'pypi';
function launchFor({ kind, command, version, digest, bin }: McpDraft): Launch {
  const name = command.trim();
  if (kind === 'binary') return { kind, command: name };
  const spec = { name, ...(version.trim() && { version: version.trim() }) };
  if (kind === 'oci') return { kind, ...spec, ...(digest.trim() && { digest: digest.trim() }) };
  return { kind, ...spec, ...(bin.trim() && { bin: bin.trim() }) };
}
export function toDraft(draft: McpDraft, forms: Record<string, string>): Payload {
  const base = {
    name: draft.name.trim(),
    scope: draft.scope,
    appOrigins: draft.appOrigins,
    autoAcceptToolChanges: draft.autoAcceptToolChanges,
    ...limitValues(draft),
    ...(draft.registryRef && { registryRef: draft.registryRef }),
  };
  if (draft.transport === 'http')
    return {
      ...base,
      transport: 'http',
      authKind: draft.authKind,
      ...(draft.secretUrl ? { urlFormId: forms.url } : { url: draft.url.trim() }),
      headers:
        draft.authKind === 'headers'
          ? draft.headers
              .filter((r) => r.key)
              .map((r) => ({ name: r.key, secretFormId: forms['headers' + r.id] }))
          : [],
    };
  return {
    ...base,
    transport: 'stdio',
    launch: launchFor(draft),
    ...(draft.hostId === LOCAL_HOST ? {} : { hostId: draft.hostId as `hst_${string}` }),
    sandbox: draft.sandbox,
    sandboxHosts: draft.sandboxHosts,
    runInstallScripts: draft.runInstallScripts && isPackage(draft.kind),
    ...(draft.cwd.trim() && { cwd: draft.cwd.trim() }),
    args: draft.args.map((row) =>
      row.secret ? { secret: true, secretFormId: forms['args' + row.id] } : row.text,
    ),
    env: draft.env
      .filter((r) => r.key)
      .map((r) => ({ key: r.key, secretFormId: forms['env' + r.id] })),
  };
}
