import * as z from 'zod';
import { AGENT_CLI_KINDS } from '../providers/agent-clis';
import { ENV_NAME } from '../security/acp-env';
import { Sha256Schema } from './uploads';
import { idSchema } from '../schemas/ids';
import {
  AcpAgentInputSchema,
  CliRuntimeSchema,
  ConnectionIdSchema,
  CredentialIdSchema,
  CredentialLabelSchema,
  CredentialStatusSchema,
  ProviderBrandSchema,
} from './provider';
import { EnforcementLevelSchema, EnforcementRowKeySchema } from './runtime';

export const AcpAgentIdSchema = idSchema('acp');
export const InstallKindSchema = z.union([
  z.enum(AGENT_CLI_KINDS),
  z.templateLiteral(['acp:acp_', z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)]),
]);
export const RuntimeFlagSchema = z.union([InstallKindSchema, z.literal('acp')]);
export const RuntimeEntrySchema = z.strictObject({
  kind: InstallKindSchema,
  hostId: idSchema('hst'),
  installed: z.boolean(),
  version: z.string().min(1).max(128).nullable(),
  supported: z.boolean(),
  flagEnabled: z.boolean(),
  disclosureAccepted: z.boolean(),
  disclosureVersion: z.int().positive().optional(),
  installable: z.boolean().optional(),
  loginAvailable: z.boolean().optional(),
  oneShot: z.boolean().optional(),
  acpAgent: z.lazy(() => AcpAgentSchema).optional(),
  credentials: z
    .array(
      z.strictObject({
        id: CredentialIdSchema,
        label: CredentialLabelSchema,
        status: CredentialStatusSchema,
        isolated: z.boolean().optional(),
        sameAccountAsSystem: z.boolean().optional(),
        hostId: idSchema('hst'),
      }),
    )
    .max(256),
});
export const SubscriptionOptionSchema = z.strictObject({
  brand: ProviderBrandSchema,
  runtime: CliRuntimeSchema,
  installed: z.boolean(),
  signedIn: z.boolean(),
  supported: z.boolean(),
  flagEnabled: z.boolean(),
  disclosureAccepted: z.boolean(),
});
export const RuntimeProbeSchema = z.strictObject({
  signedIn: z.boolean(),
  account: z.string().max(256).optional(),
  plan: z.string().max(256).optional(),
  models: z.int().nonnegative(),
});
export const RuntimeAckIdSchema = idSchema('fac');
export const FullAccessRowSchema = z.strictObject({
  key: EnforcementRowKeySchema,
  letter: EnforcementLevelSchema,
});
export const RuntimeAckRowsSchema = z
  .array(FullAccessRowSchema)
  .max(13)
  .refine((rows) => new Set(rows.map((r) => r.key)).size === rows.length);
export const EnvNameSchema = z.string().regex(ENV_NAME);
export const AcpAgentSchema = z.strictObject({
  id: AcpAgentIdSchema,
  connectionId: ConnectionIdSchema,
  registryId: z.string().min(1).max(256).optional(),
  name: CredentialLabelSchema,
  command: AcpAgentInputSchema.shape.command,
  args: AcpAgentInputSchema.shape.args.unwrap(),
  env: z.array(EnvNameSchema).max(64),
  trusted: z.boolean(),
  reviewHash: Sha256Schema,
});
export type InstallKind = z.infer<typeof InstallKindSchema>;
export type RuntimeFlag = z.infer<typeof RuntimeFlagSchema>;
export type RuntimeEntry = z.infer<typeof RuntimeEntrySchema>;
export type FullAccessRow = z.infer<typeof FullAccessRowSchema>;
export type AcpAgent = z.infer<typeof AcpAgentSchema>;
export type RuntimeProbe = z.infer<typeof RuntimeProbeSchema>;
export type SubscriptionOption = z.infer<typeof SubscriptionOptionSchema>;
