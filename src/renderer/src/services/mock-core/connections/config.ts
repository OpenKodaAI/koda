import { isId } from '@koda/contracts/ids';
import type { InputOf } from '../../procedures';
import { mcpEditBase, mcpLaunchLabel, missingMcpValues } from '@koda/contracts/mcp-settings';
import type {
  McpConfig,
  McpConsentSummary,
  McpServerDraft,
  McpServerPatch,
} from '@koda/contracts/entities/mcp';
import { stableJson } from '../../data/keys';
import { sha256 } from '../../binary';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
import { reviewOnHost } from './on-host';
import { privateForm } from './shared';

export const hashOf = (value: unknown) => sha256(new TextEncoder().encode(stableJson(value)));
const mask = '•••';
function invalid(): never {
  fail('mcp.invalid_config');
}
function httpEndpoint(config: McpConfig) {
  if (
    config.launch ||
    (!config.url && !config.secretUrl) ||
    config.args.length ||
    config.env.length ||
    config.hostId ||
    config.sandbox
  )
    invalid();
  if ((config.authKind === 'headers') !== !!config.headers.length) invalid();
  if (config.secretUrl) return mask;
  return publicUrl(config.url ?? '');
}
function publicUrl(value: string) {
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.search || url.hash) invalid();
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  )
    invalid();
  return url.href;
}
function endpoint(config: McpConfig) {
  if (config.transport === 'http') return httpEndpoint(config);
  if (
    config.authKind !== 'none' ||
    config.transport !== 'stdio' ||
    config.url ||
    config.secretUrl ||
    config.headers.length ||
    !config.launch
  )
    invalid();
  return mcpLaunchLabel(config.launch);
}
function summary(config: McpConfig): McpConsentSummary {
  const statements = [];
  const sandboxed = config.transport === 'stdio' && config.sandbox === true;
  if (
    config.launch?.kind === 'binary' &&
    /(?:^|[/\\])(bash|sh|zsh|cmd|powershell)(?:\.exe)?$/i.test(config.launch.command)
  )
    statements.push({ key: 'mcp.consent.runs_shell' });
  if (config.transport === 'stdio' && !sandboxed)
    statements.push({ key: 'mcp.consent.unsandboxed' });
  if (config.runInstallScripts) statements.push({ key: 'mcp.consent.install_scripts' });
  if (missingMcpValues(config)) statements.push({ key: 'mcp.consent.missing_value' });
  return {
    endpoint: [endpoint(config), ...config.args.map((arg) => JSON.stringify(arg))].join(' '),
    envKeys: config.env.map((e) => e.key),
    sandboxed,
    sandboxHosts: config.sandboxHosts ?? [],
    appOrigins: config.appOrigins ?? [],
    integrity: config.launch?.kind === 'oci' ? config.launch.digest : undefined,
    cwd: config.cwd,
    host: config.hostId,
    files: [],
    statements,
  };
}
const keys = new Set<keyof McpServerDraft>([
  'name',
  'transport',
  'scope',
  'launch',
  'cwd',
  'hostId',
  'sandbox',
  'sandboxHosts',
  'appOrigins',
  'runInstallScripts',
  'authKind',
  'autoAcceptToolChanges',
  'callTimeoutMs',
  'idleStopMs',
  'concurrency',
  'registryRef',
  'args',
  'env',
  'headers',
  'url',
  'urlFormId',
]);
function validate(config: McpConfig) {
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(config.name) || !config.scope) invalid();
  if (
    /secret:\/\/|:\/\/[^/\s"]+@|bearer\s+|(?:token|password|secret|api[_-]?key)[=:]|(?:ghp_|sk-)[\w-]{8,}|-----BEGIN .*PRIVATE KEY/i.test(
      stableJson(config),
    )
  )
    invalid();
  for (const [index, arg] of config.args.entries()) {
    if (
      /^--(?:password|token|api-key|secret)$/i.test(arg) &&
      !config.secretArgs.includes(index + 1)
    )
      invalid();
  }
  const env = config.env.map((e) => e.key.toUpperCase());
  const headers = config.headers.map((e) => e.name.toLowerCase());
  if (new Set(env).size !== env.length || new Set(headers).size !== headers.length) invalid();
  if (
    env.some((key) =>
      /^(KODA_|__PROTO__$|TMPDIR$|TEMP$|TMP$|NODE_OPTIONS$|LD_PRELOAD$|DYLD_)/.test(key),
    )
  )
    invalid();
  if (
    headers.some((h) =>
      /^(host|connection|content-length|transfer-encoding|proxy-.*|cookie|upgrade)$/.test(h),
    )
  )
    invalid();
  if (config.sandboxHosts?.some((h) => !/^[a-zA-Z0-9.-]+$/.test(h))) invalid();
  if (config.appOrigins?.some((v) => URL.parse(v)?.origin !== v || !/^https?:/.test(v))) invalid();
}
type Bind = (handle?: string) => boolean;
function argumentsFor(args: McpServerDraft['args'], base: McpConfig | undefined, bind: Bind) {
  const secretArgs: number[] = args ? [] : (base?.secretArgs ?? []);
  const missingArgs: number[] = args ? [] : (base?.missingArgs ?? []);
  const safeArgs = args?.map((item, index) => {
    if (typeof item === 'string') return item;
    if (item.secret !== true) invalid();
    const stored = base?.secretArgs.includes(index) && !base?.missingArgs?.includes(index);
    if (!bind(item.secretFormId) && !stored) missingArgs.push(index);
    secretArgs.push(index);
    return mask;
  });

  return { args: safeArgs ?? base?.args ?? [], secretArgs, missingArgs };
}
function valuesFor(
  { env, headers }: Partial<McpServerDraft>,
  base: McpConfig | undefined,
  bind: Bind,
) {
  return {
    env:
      env?.map(({ key, secretFormId }) => ({
        key,
        set: bind(secretFormId) || !!base?.env.some((s) => s.key === key && s.set),
      })) ??
      base?.env ??
      [],
    headers:
      headers?.map(({ name, secretFormId }) => ({
        name,
        set: bind(secretFormId) || !!base?.headers.some((s) => s.name === name && s.set),
      })) ??
      base?.headers ??
      [],
  };
}
function settings(
  { args, env, headers, urlFormId, cwd, hostId, ...fields }: McpServerPatch,
  base: McpConfig | undefined,
  bind: Bind,
) {
  const merged = { ...base, ...fields };
  if (!merged.name || !merged.transport || !merged.scope) invalid();
  if (urlFormId && fields.url) invalid();
  const place = hostId === null ? undefined : (hostId ?? base?.hostId);
  const config: McpConfig = {
    ...merged,
    hostId: place,
    name: merged.name,
    transport: merged.transport,
    scope: merged.scope,
    cwd: cwd === null ? undefined : (cwd ?? (place === base?.hostId ? base?.cwd : undefined)),
    missingUrl: !urlFormId && !fields.url && !!base?.missingUrl,
    ...argumentsFor(args, base, bind),
    ...valuesFor({ env, headers }, base, bind),
    secretUrl: bind(urlFormId) || (!fields.url && !!base?.secretUrl),
  };
  if (config.secretUrl) delete config.url;
  config.authKind ??= config.headers.length ? 'headers' : 'none';
  return config;
}
type Patch = InputOf<'mcp.updateServer'>['patch'];
function checkIds(patch: Patch): asserts patch is McpServerPatch {
  const { scope, hostId } = patch;
  if (scope?.kind === 'agent' && !isId('agt', scope.id)) invalid();
  if (scope?.kind === 'project' && !isId('rep', scope.id)) invalid();
  if (hostId && !isId('hst', hostId)) invalid();
  checkFormIds(patch);
}
function checkFormIds(patch: Patch) {
  const fields = [...(patch.env ?? []), ...(patch.headers ?? []), ...(patch.args ?? [])];
  for (const field of fields) {
    if (
      typeof field !== 'string' &&
      field.secretFormId !== undefined &&
      !isId('sfm', field.secretFormId)
    )
      invalid();
  }
  if (patch.urlFormId !== undefined && !isId('sfm', patch.urlFormId)) invalid();
}
export async function prepare(ctx: MockContext, patch: Patch, id?: string, base?: McpConfig) {
  checkIds(patch);
  if (Object.keys(patch).some((key) => !keys.has(key as keyof McpServerDraft))) invalid();
  const handles = new Set<string>();
  function bind(handle?: string) {
    if (!handle) return false;
    if (handles.has(handle)) invalid();
    handles.add(handle);
    return true;
  }
  const config = settings(patch, base ? mcpEditBase(base, patch.transport) : undefined, bind);
  validate(config);
  await reviewOnHost(ctx, config);
  const consentSummary = summary(config);
  const configHash = await hashOf({
    ...config,
    name: undefined,
    missingArgs: undefined,
    callTimeoutMs: undefined,
    idleStopMs: undefined,
    concurrency: undefined,
    env: consentSummary.envKeys,
    headers: config.headers.map((h) => h.name),
  });
  const forms = [...handles].map((handle) => privateForm(ctx, handle, 'mcp', id));
  if (forms.some((form) => form.fieldNames.length !== 1 || form.secretFields.length !== 1))
    invalid();
  return {
    config,
    configHash,
    consentSummary,
    claim: () => {
      if (forms.some((f) => f.claimed)) fail('secure_form.answered');
      for (const form of forms) form.claimed = true;
    },
  };
}
