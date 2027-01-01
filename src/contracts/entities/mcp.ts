import * as z from 'zod';
import { MessageRefSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import { AgentIdSchema } from './agent-parts';
import { ToolClassSchema, ToolNameSchema } from './tool';
import { Sha256Schema } from './uploads';
import { SecureFormIdSchema } from './vault';

export const McpServerIdSchema = idSchema('mcp');
export const McpToolNameSchema = z.string().min(1).max(128);
export const McpScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workspace') }),
  z.strictObject({ kind: z.literal('agent'), id: AgentIdSchema }),
  z.strictObject({ kind: z.literal('project'), id: idSchema('rep') }),
]);
export const McpRuntimeKindSchema = z.enum(['node', 'uv']);
export const McpRuntimeViewSchema = z.strictObject({
  kind: McpRuntimeKindSchema,
  source: z.enum(['system', 'managed', 'none']),
  version: z.string().optional(),
  path: z.string().optional(),
  pinned: z.string(),
  url: z.string().optional(),
  bytes: z.int().positive().optional(),
  directory: z.string().optional(),
  consentedMajor: z.int().nonnegative().optional(),
});
const command = z.string().min(1).max(4096);
const packageName = z.string().min(1).max(512);
const version = z.string().min(1).max(200);
const packageSpec = { name: packageName, version: version.optional() };
export const McpLaunchSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('npm'), ...packageSpec, bin: packageName.optional() }),
  z.strictObject({ kind: z.literal('pypi'), ...packageSpec, bin: packageName.optional() }),
  z.strictObject({
    kind: z.literal('oci'),
    ...packageSpec,
    digest: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/)
      .optional(),
  }),
  z.strictObject({ kind: z.literal('binary'), command }),
]);
const name = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/);
const transport = z.enum(['stdio', 'http']);
const origin = z.enum(['user', 'registry', 'import', 'integration']);
const key = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,254}$/);
const headerName = z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_|~-]{1,128}$/);
const set = z.boolean();
const url = z.string().min(1).max(8192);
const secretFormId = SecureFormIdSchema.optional();
const arg = z.string().max(32_768);
const domains = z.array(z.string().min(1).max(2048)).max(128);
const authKind = z.enum(['none', 'oauth', 'headers']);
const settings = {
  name,
  transport,
  scope: McpScopeSchema,
  launch: McpLaunchSchema.optional(),
  cwd: command.optional(),
  hostId: idSchema('hst').optional(),
  sandbox: z.boolean().optional(),
  sandboxHosts: domains.optional(),
  appOrigins: domains.optional(),
  runInstallScripts: z.boolean().optional(),
  authKind: authKind.optional(),
  autoAcceptToolChanges: z.boolean().optional(),
  callTimeoutMs: z.int().min(5000).max(1_800_000).optional(),
  idleStopMs: z.union([z.literal(0), z.int().min(60_000).max(7_200_000)]).optional(),
  concurrency: z.int().min(1).max(32).optional(),
  registryRef: z.string().max(512).optional(),
};
export const McpDraftSchema = z.strictObject({
  ...settings,
  args: z
    .array(z.union([arg, z.strictObject({ secret: z.literal(true), secretFormId })]))
    .max(512)
    .optional(),
  env: z.array(z.strictObject({ key, secretFormId })).max(128).optional(),
  headers: z
    .array(z.strictObject({ name: headerName, secretFormId }))
    .max(64)
    .optional(),
  url: url.optional(),
  urlFormId: secretFormId,
});
export const McpPatchSchema = McpDraftSchema.partial().extend({
  cwd: command.nullish(),
  /** `null` brings a server back to this computer. */
  hostId: idSchema('hst').nullish(),
});
const positions = z.array(z.int().nonnegative()).max(512);
export const McpConfigSchema = z.strictObject({
  ...settings,
  args: z.array(arg).max(512),
  env: z.array(z.strictObject({ key, set })).max(128),
  headers: z.array(z.strictObject({ name: headerName, set })).max(64),
  url: url.optional(),
  secretArgs: positions,
  secretUrl: set,
  missingArgs: positions.optional(),
  missingUrl: set.optional(),
});
export const McpConsentSummarySchema = z.strictObject({
  endpoint: z.string(),
  host: z.string().optional(),
  cwd: z.string().optional(),
  envKeys: z.array(key),
  sandboxed: z.boolean(),
  sandboxHosts: domains,
  appOrigins: domains,
  statements: z.array(MessageRefSchema),
  integrity: z.string().optional(),
  lockHash: Sha256Schema.optional(),
  lockedDependencies: z.int().nonnegative().optional(),
  authOrigins: domains.optional(),
  files: z.array(z.strictObject({ path: command, sha256: Sha256Schema })).max(512),
});
export const McpServerViewSchema = z.strictObject({
  id: McpServerIdSchema,
  name,
  transport,
  endpoint: z.string(),
  status: z.enum(['running', 'stopped', 'starting', 'error']),
  enabled: set,
  toolCount: z.int().nonnegative(),
  tools: z.array(McpToolNameSchema).max(200),
  env: z.array(z.strictObject({ key, set })).max(128),
  error: MessageRefSchema.optional(),
  attention: z.enum(['consent', 'auth', 'tools-changed', 'runtime-missing']).optional(),
  scope: McpScopeSchema,
  origin,
  sandboxed: set,
  configHash: Sha256Schema,
  consentSummary: McpConsentSummarySchema.optional(),
  accountId: idSchema('acc').optional(),
});
export const McpServerDetailsSchema = McpServerViewSchema.extend({ config: McpConfigSchema });
export const McpToolViewSchema = z.strictObject({
  name: McpToolNameSchema,
  exposedName: ToolNameSchema,
  title: z.string().optional(),
  description: z.string(),
  state: z.enum(['pending', 'approved', 'changed', 'rejected', 'removed']),
  enabled: set,
  risk: z.array(ToolClassSchema).max(9),
  changedFields: z.array(z.string()).optional(),
  inputSchema: z.record(z.string(), z.json()).optional(),
  outputSchema: z.record(z.string(), z.json()).optional(),
  previous: z
    .strictObject({
      description: z.string(),
      inputSchema: z.record(z.string(), z.json()),
      outputSchema: z.record(z.string(), z.json()).optional(),
    })
    .optional(),
});
export const McpToolListSchema = z.strictObject({
  tools: z.array(McpToolViewSchema),
  warning: MessageRefSchema.optional(),
  toolsHash: Sha256Schema,
});
export const McpImportCandidateSchema = z.strictObject({
  id: z.string().min(1).max(128),
  source: z.enum([
    'claude-user',
    'claude-project',
    'claude-desktop',
    'codex',
    'cursor-user',
    'cursor-project',
  ]),
  name: z.string(),
  scope: McpScopeSchema,
  endpoint: z.string(),
  args: z.array(arg),
  envKeys: z.array(key),
  flags: z.array(z.enum(['unpinned', 'runs-shell', 'windows-shim', 'has-secrets', 'duplicate'])),
  error: MessageRefSchema.optional(),
});
export const McpRegistryEntrySchema = z.strictObject({
  name: packageName,
  description: z.string(),
  version,
  repositoryUrl: url.optional(),
  packages: z.array(
    z.strictObject({
      registryType: z.string(),
      identifier: packageName,
      version: version.optional(),
      transport: z.string(),
    }),
  ),
  remotes: z.array(z.strictObject({ url, type: z.string() })),
});
export type McpScope = z.infer<typeof McpScopeSchema>;
export type McpLaunch = z.infer<typeof McpLaunchSchema>;
export type McpServerDraft = z.infer<typeof McpDraftSchema>;
export type McpServerPatch = z.infer<typeof McpPatchSchema>;
export type McpConfig = z.infer<typeof McpConfigSchema>;
export type McpServerView = z.infer<typeof McpServerViewSchema>;
export type McpServerDetails = z.infer<typeof McpServerDetailsSchema>;
export type McpToolView = z.infer<typeof McpToolViewSchema>;
export type McpToolList = z.infer<typeof McpToolListSchema>;
export type McpConsentSummary = z.infer<typeof McpConsentSummarySchema>;
export type McpRegistryEntry = z.infer<typeof McpRegistryEntrySchema>;
export type McpImportCandidate = z.infer<typeof McpImportCandidateSchema>;
export type McpRuntimeView = z.infer<typeof McpRuntimeViewSchema>;
