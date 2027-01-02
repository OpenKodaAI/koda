import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { AgentIdSchema as agentId, IntegrationIdSchema as id } from '../entities/agent-parts';
import {
  ConnectionFlowIdSchema as flowId,
  ConnectionFlowSchema,
  IntegrationConnectEventSchema,
} from '../entities/connection-flows';
import {
  AccountIdSchema as accountId,
  ConnectMethodSchema,
  ConnectMethodTypeSchema,
  ConnectModeSchema as mode,
  ConnectionOptionsSchema,
  IntegrationAccessSchema,
  IntegrationActivityViewSchema,
  IntegrationAccountViewSchema,
  IntegrationViewSchema,
  IntegrationDetailsSchema,
  IntegrationGrantsViewSchema,
} from '../entities/integrations';
import { ServiceActionSchema } from '../entities/service-card';
import { SecureFormIdSchema } from '../entities/vault';
import { MessageRefSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import { SERVICE_ACTION_TEXT_MAX } from '../service-cards';
import {
  commandInput,
  commandResult,
  CursorSchema,
  OkResultSchema,
  page,
  StreamIdSchema,
  streamFrame,
} from './common';
const label = z.string().min(1).max(256);
const challenge = z.string().min(1).max(512);
const account = { id, accountId };
const grantId = idSchema('ihg');
const integration = commandResult(IntegrationViewSchema);
const flow = commandResult(ConnectionFlowSchema);
export const integrationsContract = {
  list: oc.input(z.strictObject({})).output(z.array(IntegrationViewSchema).max(100)),
  get: oc.input(z.strictObject({ id })).output(IntegrationDetailsSchema),
  listActivity: oc
    .input(
      z.strictObject({
        integrationId: id,
        accountId: accountId.optional(),
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(50).optional(),
      }),
    )
    .output(page(IntegrationActivityViewSchema, 50)),
  connectMethods: oc.input(z.strictObject({ id, mode })).output(z.array(ConnectMethodSchema)),
  /**
   * What the person copied at the service since `begin` (L16 §5.1.1). A secret stays in the Core:
   * the answer names the Secure Form that holds it.
   */
  takeCopied: oc
    .input(commandInput({ id, method: ConnectMethodTypeSchema, begin: z.literal(true).optional() }))
    .output(
      commandResult(
        z.strictObject({
          found: z
            .union([
              z.strictObject({ field: label, value: label }),
              z.strictObject({ field: label, secretFormId: SecureFormIdSchema }),
            ])
            .nullable(),
        }),
      ),
    ),
  startConnect: oc
    .input(
      commandInput({
        id,
        mode,
        method: ConnectMethodTypeSchema,
        input: ConnectionOptionsSchema.optional(),
      }).refine(
        ({ id, method, input }) =>
          input?.postgres === undefined || (id === 'postgres' && method === 'connection-string'),
      ),
    )
    .output(flow),
  cancelConnect: oc.input(commandInput({ flowId })).output(OkResultSchema),
  nameAccount: oc
    .input(commandInput({ flowId, name: label, handle: z.string().max(512) }))
    .output(OkResultSchema),
  setDefaultAccount: oc.input(commandInput(account)).output(integration),
  setAccountAgents: oc
    .input(commandInput({ ...account, agentIds: z.array(agentId) }))
    .output(integration),
  setAgentAccess: oc
    .input(
      commandInput({
        id,
        agentId,
        access: IntegrationAccessSchema,
        askFirst: z.boolean(),
        replyInPlace: z.boolean().optional(),
      }),
    )
    .output(commandResult(IntegrationGrantsViewSchema)),
  setScopeEnabled: oc
    .input(commandInput({ id, scopeId: label, enabled: z.boolean() }))
    .output(
      commandResult(IntegrationViewSchema.extend({ reconsent: z.array(accountId).optional() })),
    ),
  disconnectAccount: oc.input(commandInput(account)).output(integration),
  disconnectAll: oc.input(commandInput({ id })).output(integration),
  setAllowOnHosts: oc
    .input(commandInput({ ...account, allow: z.boolean(), challenge: challenge.optional() }))
    .output(
      commandResult(
        z.union([
          IntegrationViewSchema,
          z.strictObject({
            confirmationRequired: z.literal(true),
            message: MessageRefSchema,
            challenge,
          }),
        ]),
      ),
    ),
  setApiCredential: oc
    .input(commandInput({ ...account, secretFormId: SecureFormIdSchema.nullable() }))
    .output(commandResult(z.strictObject({ ok: z.literal(true), apiScopes: z.array(z.string()) }))),
  authorizeHost: oc.input(commandInput({ ...account, hostId: idSchema('hst') })).output(flow),
  revokeHostGrant: oc.input(commandInput({ ...account, grantId })).output(integration),
  confirmHostGrantRevoked: oc.input(commandInput({ grantId })).output(OkResultSchema),
  checkAccount: oc.input(commandInput(account)).output(commandResult(IntegrationAccountViewSchema)),
  /**
   * What the person clicks on the card of a service (L08 §9.4). The Core reads the item from the
   * stored card and builds the call itself. Errors: `message.not_found`, `db.conflict` (the card
   * changed), `integrations.*`, `mcp.*`, `guardrail.killed`.
   */
  act: oc
    .input(
      commandInput({
        messageId: idSchema('msg'),
        /** The place of the card among the blocks of the message. */
        block: z.int().min(0).max(10_000),
        ref: z.string().min(1).max(512),
        action: ServiceActionSchema,
        /** The words of a reply or a comment. */
        text: z.string().trim().min(1).max(SERVICE_ACTION_TEXT_MAX).optional(),
      }),
    )
    .output(OkResultSchema),
  connectFlow: oc
    .input(z.strictObject({ flowId, streamId: StreamIdSchema.optional() }))
    .output(eventIterator(streamFrame(IntegrationConnectEventSchema, z.int().nonnegative()))),
};
