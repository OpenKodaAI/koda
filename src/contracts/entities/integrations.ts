import * as z from 'zod';
import { MessageRefSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import { AgentIdSchema, IntegrationIdSchema, TOOL_ACCESS_LEVELS } from './agent-parts';
import { RunIdSchema } from './session';
import { BlobIdSchema } from './storage';
import { SecureFormIdSchema } from './vault';

export const AccountIdSchema = idSchema('acc');
export const ConnectMethodTypeSchema = z.enum([
  'oauth-mcp',
  'device',
  'oauth-pkce',
  'byo-oauth',
  'token',
  'secret-url',
  'connection-string',
  'cli',
  'none',
  'authorize-token',
  'client-credentials',
]);
export const ConnectModeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('new') }),
  z.strictObject({ kind: z.literal('add') }),
  z.strictObject({ kind: z.literal('reconnect'), accountId: AccountIdSchema }),
]);
const label = z.string().min(1).max(256);
const postgresTls = z.enum(['verify-full', 'require', 'disable']);
const postgresTimeout = z.int().min(1).max(300);
export const PostgresOptionsSchema = z
  .strictObject({
    tls: postgresTls.optional(),
    timeoutSeconds: postgresTimeout.optional(),
    /** Rechecked against the canonical destination in the private form before any connection. */
    risk: z
      .strictObject({
        host: z
          .string()
          .min(1)
          .max(253)
          .regex(/^[a-zA-Z0-9.:[\]_-]+$/),
        port: z.int().min(1).max(65535),
        tls: z.enum(['require', 'disable']),
      })
      .optional(),
  })
  .refine((value) => value.risk === undefined || value.tls === value.risk.tls);
export type PostgresOptions = z.infer<typeof PostgresOptionsSchema>;
export const ConnectionOptionsSchema = z.strictObject({
  postgres: PostgresOptionsSchema.optional(),
  clientId: z.string().min(1).max(2048).optional(),
  baseUrl: z.string().min(1).max(4096).optional(),
  region: label.optional(),
  secretFormId: SecureFormIdSchema.optional(),
  agentId: AgentIdSchema.optional(),
  tenant: label.optional(),
  project: label.optional(),
  email: label.optional(),
  account: label.optional(),
});
/** One thing to do at the service, with the page where it is done (L16 §5.1.1). */
export const SetupStepSchema = z.strictObject({
  text: MessageRefSchema,
  /** `{name}` stands for what the person typed in the field of that name. */
  page: z.string().startsWith('https://').max(4096).optional(),
  /** What that page asks for and Koda knows. */
  copy: z.array(z.string().min(1).max(4096)).max(8).optional(),
});
export const ConnectMethodSchema = z.strictObject({
  type: ConnectMethodTypeSchema,
  available: z.boolean(),
  preferred: z.literal(true).optional(),
  /** More work than the other ways into the service. The dialog shows it after them. */
  last: z.literal(true).optional(),
  setup: z.array(SetupStepSchema).min(1).max(6).optional(),
  /** Koda can take what the person copies at the service (`takeCopied`). */
  takesCopied: z.literal(true).optional(),
  detected: z.string().optional(),
  reason: MessageRefSchema.optional(),
  guideUrl: z.string().optional(),
  manifest: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  fields: z
    .array(
      z.strictObject({
        name: label,
        label: MessageRefSchema,
        secret: z.boolean(),
        required: z.boolean(),
        /** How a value starts and how long it is, as the source of a regular expression. A hint. */
        shape: z.string().min(1).max(200).optional(),
      }),
    )
    .optional(),
});
export const IntegrationAccessSchema = z.enum(TOOL_ACCESS_LEVELS);
export const IntegrationGrantViewSchema = z.strictObject({
  agentId: AgentIdSchema,
  access: IntegrationAccessSchema,
  askFirst: z.boolean(),
  replyInPlace: z.boolean(),
});
export const IntegrationHostGrantSchema = z.strictObject({
  id: idSchema('ihg'),
  hostId: idSchema('hst'),
  kind: z.enum(['oauth-grant', 'copy']),
  /** Of the separate API credential of the account (§5.13). Absent: of its sign-in. */
  credential: z.literal('api').optional(),
  status: z.enum(['push_owed', 'active', 'needs_reauthorize', 'revoke_owed', 'revoked']),
  revocation: z.enum(['endpoint', 'manual', 'none']),
  revokeUrl: z.string().optional(),
});
export const IntegrationAccountViewSchema = z.strictObject({
  id: AccountIdSchema,
  name: label,
  handle: z.string().max(512),
  avatarBlobId: BlobIdSchema.optional(),
  status: z.enum(['connected', 'expired', 'error']),
  statusReason: MessageRefSchema.optional(),
  connectedAt: z.iso.datetime(),
  agentIds: z.array(AgentIdSchema),
  isDefault: z.boolean(),
  method: ConnectMethodTypeSchema,
  expiresAt: z.iso.datetime().optional(),
  checkedAt: z.iso.datetime().optional(),
  allowOnHosts: z.boolean(),
  apiCredentialSet: z.boolean(),
  apiScopes: z.array(z.string()),
  grantsOnHosts: z.array(IntegrationHostGrantSchema).optional(),
  site: z.string().optional(),
  region: z.string().optional(),
  uncoveredTools: z.array(z.string()).optional(),
  postgres: z
    .strictObject({
      tls: postgresTls,
      timeoutSeconds: postgresTimeout,
      roleCanWrite: z.boolean().nullable(),
    })
    .optional(),
});
export const IntegrationActivityViewSchema = z.strictObject({
  id: idSchema('iac'),
  accountId: AccountIdSchema,
  integrationId: IntegrationIdSchema,
  agentId: AgentIdSchema.optional(),
  runId: RunIdSchema.optional(),
  tool: z.string().optional(),
  action: MessageRefSchema,
  at: z.iso.datetime(),
  result: z.enum(['success', 'failure', 'pending']),
});
export const IntegrationCategorySchema = z.enum([
  'code',
  'communication',
  'productivity',
  'data',
  'design',
  'project',
  'mcp',
]);
export const IntegrationKindSchema = z.enum([
  'native',
  'remote-mcp',
  'local-mcp',
  'bridge',
  'link',
]);
export const IntegrationScopeViewSchema = z.strictObject({
  id: label,
  label,
  description: z.string(),
  granted: z.boolean(),
  risky: z.boolean().optional(),
});
export const IntegrationViewSchema = z.strictObject({
  id: IntegrationIdSchema,
  name: label,
  brand: label,
  category: IntegrationCategorySchema,
  description: z.string(),
  accounts: z.array(IntegrationAccountViewSchema).max(10),
  status: z.enum(['connected', 'available', 'needs-attention']),
  account: z.string().optional(),
  scopes: z.array(IntegrationScopeViewSchema),
  agentIds: z.array(AgentIdSchema),
  connectedAt: z.iso.datetime().optional(),
  recommended: z.boolean().optional(),
  kind: IntegrationKindSchema,
  multiAccount: z.boolean(),
  delivery: z.enum(['M5', 'M6', 'M7']),
  verification: z.enum(['verified', 'failed', 'unverified']),
  available: z.boolean(),
  regions: z
    .array(
      z.strictObject({
        id: label,
        label,
        /** The vendor runs no MCP server here, so only its API answers. */
        mcp: z.literal(false).optional(),
      }),
    )
    .optional(),
});
export const IntegrationGrantsViewSchema = IntegrationViewSchema.extend({
  grants: z.array(IntegrationGrantViewSchema),
});
export const IntegrationDetailsSchema = IntegrationGrantsViewSchema.extend({
  methods: z.array(ConnectMethodSchema),
  owedHostGrants: z
    .array(
      IntegrationHostGrantSchema.extend({
        status: z.literal('revoke_owed'),
        integrationId: IntegrationIdSchema,
        accountLabel: label,
        revokeUrl: z.url({ protocol: /^https$/ }).optional(),
      }),
    )
    .optional(),
});
export type IntegrationView = z.infer<typeof IntegrationViewSchema>;
export type IntegrationAccountView = z.infer<typeof IntegrationAccountViewSchema>;
export type IntegrationActivityView = z.infer<typeof IntegrationActivityViewSchema>;
export type IntegrationGrantView = z.infer<typeof IntegrationGrantViewSchema>;
export type IntegrationHostGrant = z.infer<typeof IntegrationHostGrantSchema>;
export type IntegrationDetails = z.infer<typeof IntegrationDetailsSchema>;
export type SetupStep = z.infer<typeof SetupStepSchema>;
export type ConnectMethod = z.infer<typeof ConnectMethodSchema>;
export type ConnectMethodType = z.infer<typeof ConnectMethodTypeSchema>;
export type ConnectMode = z.infer<typeof ConnectModeSchema>;
export type ConnectionOptions = z.infer<typeof ConnectionOptionsSchema>;
