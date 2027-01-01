import * as z from 'zod';
import { KodaErrorSchema, MessageRefSchema } from '../schemas/error';
import { AccountIdSchema } from './integrations';
import { McpToolViewSchema } from './mcp';

export const ConnectionFlowIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
export const ConnectionFlowSchema = z.strictObject({ flowId: ConnectionFlowIdSchema });
const commonFailure = z.strictObject({ state: z.literal('failed'), error: KodaErrorSchema });
const cancelled = z.strictObject({ state: z.literal('cancelled') });
const exchanging = z.strictObject({ state: z.literal('exchanging') });
export const McpAuthEventSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('discovering') }),
  z.strictObject({ state: z.literal('registering') }),
  z.strictObject({
    state: z.literal('confirming-issuer'),
    reason: z.enum(['cross_domain', 'private_origin']),
    serverOrigin: z.string(),
    issuerOrigin: z.string(),
  }),
  z.strictObject({ state: z.literal('needs-client'), issuerOrigin: z.string() }),
  z.strictObject({ state: z.literal('awaiting-browser') }),
  exchanging,
  commonFailure,
  cancelled,
  z.strictObject({ state: z.literal('denied') }),
  z.strictObject({ state: z.literal('timed-out') }),
  z.strictObject({ state: z.literal('completed') }),
]);
export const IntegrationConnectEventSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('opening-browser') }),
  z.strictObject({
    state: z.literal('awaiting-user'),
    deviceCode: z
      .strictObject({
        userCode: z.string().min(1).max(128),
        verificationUri: z.string().min(1).max(8192),
        expiresAt: z.iso.datetime(),
      })
      .optional(),
  }),
  exchanging,
  commonFailure,
  cancelled,
  z.strictObject({ state: z.literal('needs-client'), authFlowId: ConnectionFlowIdSchema }),
  z.strictObject({ state: z.literal('probing-identity') }),
  z.strictObject({ state: z.literal('needs-name') }),
  z.strictObject({
    state: z.literal('completed'),
    accountId: AccountIdSchema,
    notice: MessageRefSchema.optional(),
    tools: z.array(McpToolViewSchema).optional(),
  }),
]);
export const McpLogItemSchema = z.strictObject({
  seq: z.int().nonnegative(),
  at: z.iso.datetime(),
  level: z.enum(['info', 'warn', 'error']),
  source: z.enum(['koda', 'stderr', 'protocol']),
  text: z.string(),
});
export const McpRuntimeEventSchema = z.strictObject({
  step: z.enum(['download', 'verify', 'unpack', 'check']),
  pct: z.number().min(0).max(100),
  done: z.boolean(),
  error: KodaErrorSchema.optional(),
});
export type McpAuthEvent = z.infer<typeof McpAuthEventSchema>;
export type IntegrationConnectEvent = z.infer<typeof IntegrationConnectEventSchema>;
export type McpLogItem = z.infer<typeof McpLogItemSchema>;
export type McpRuntimeEvent = z.infer<typeof McpRuntimeEventSchema>;
