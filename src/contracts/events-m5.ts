import * as z from 'zod';
import { IntegrationIdSchema } from './entities/agent-parts';
import {
  AccountIdSchema,
  IntegrationGrantViewSchema,
  IntegrationHostGrantSchema,
} from './entities/integrations';
import { McpServerIdSchema, McpRuntimeKindSchema } from './entities/mcp';
import { producer } from './event-producer';
import { ErrorCodeSchema } from './schemas/error';
import { PrincipalSchema } from './schemas/principal';

const serverId = McpServerIdSchema;
const server = z.strictObject({ serverId });
const kind = McpRuntimeKindSchema;
const count = z.int().nonnegative();
const auth = z
  .strictObject({ serverId: serverId.optional(), integrationAccountId: AccountIdSchema.optional() })
  .refine((owner) => Boolean(owner.serverId || owner.integrationAccountId));
const actor = PrincipalSchema;
const integrationId = IntegrationIdSchema;
const accountId = AccountIdSchema;
const link = z.strictObject({ integrationId, accountId, actor });
const issue = link.extend({ reason: ErrorCodeSchema });
const host = IntegrationHostGrantSchema.shape;
const mcp = producer('L15 §3.4');
const account = producer('L16 §3.4');

export const M5_EVENT_CATALOGUE = {
  'mcp.server_failed': mcp(true, server.extend({ code: ErrorCodeSchema })),
  'mcp.tools_changed': mcp(true, server.extend({ added: count, changed: count, removed: count })),
  'mcp.auth_required': mcp(true, auth),
  'mcp.server_added': mcp(false, server),
  'mcp.server_started': mcp(false, server),
  'mcp.server_stopped': mcp(false, server),
  'mcp.consent_required': mcp(false, server),
  'mcp.auth_completed': mcp(false, auth),
  'mcp.elicitation_requested': mcp(false, server),
  'mcp.runtime_installed': mcp(
    false,
    z.strictObject({ kind, version: z.string().min(1).max(200) }),
  ),
  'mcp.runtime_failed': mcp(true, z.strictObject({ kind, code: ErrorCodeSchema })),
  'integration.account_expired': account(true, issue),
  'integration.account_error': account(true, issue),
  'integration.account_connected': account(false, link),
  'integration.account_reconnected': account(false, link),
  'integration.account_removed': account(false, link),
  'integration.default_changed': account(false, link),
  'integration.grant_changed': account(
    false,
    IntegrationGrantViewSchema.extend({ integrationId, actor }),
  ),
  'integration.scopes_changed': account(false, link),
  'integration.host_grant_changed': account(
    true,
    z.strictObject({
      accountId,
      hostId: host.hostId,
      grantId: host.id,
      status: host.status,
      actor,
    }),
  ),
} as const;
