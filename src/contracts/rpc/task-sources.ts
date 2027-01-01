import { oc } from '@orpc/contract';
import * as z from 'zod';
import { AgentIdSchema } from '../entities/agent-parts';
import { AccountIdSchema } from '../entities/integrations';
import {
  LinkedSourceSchema,
  TASK_SOURCE_LIMITS,
  TaskAssigneeMapSchema,
  TaskImportModeSchema,
  TaskScopeSchema,
  TaskSourceIdSchema,
  TaskSourceLinkSchema,
  TaskSourcePreviewSchema,
  TaskStateMapSchema,
  UpstreamIdSchema,
} from '../entities/task-sync';
import { OkResultSchema, commandInput, commandResult } from './common';

/**
 * `taskSources.*` (L17 §3.1, §3.2, §5.10): links to Linear teams and Jira projects. An unknown link
 * answers `rpc.not_found` (R4123). Metadata: `work-meta.ts`.
 */

const scope = {
  source: LinkedSourceSchema,
  accountId: AccountIdSchema,
  scopeId: UpstreamIdSchema,
};
const byLink = { id: TaskSourceIdSchema };
const link = commandResult(TaskSourceLinkSchema);
const mapping = {
  filter: z.string().max(TASK_SOURCE_LIMITS.filterMax).optional(),
  stateMap: TaskStateMapSchema.optional(),
  assigneeMap: TaskAssigneeMapSchema.optional(),
};

export const taskSourcesContract = {
  list: oc
    .input(z.strictObject({}))
    .output(z.array(TaskSourceLinkSchema).max(TASK_SOURCE_LIMITS.links)),
  /**
   * The teams or projects that the account can see, by name. Empty when an MCP server lists none:
   * `preview` takes an id or a key that was typed. Errors: `integrations.not_connected`.
   */
  scopes: oc
    .input(z.strictObject({ source: scope.source, accountId: scope.accountId }))
    .output(z.array(TaskScopeSchema).max(TASK_SOURCE_LIMITS.scopes)),
  /** Errors: `integrations.not_connected`. */
  preview: oc.input(z.strictObject(scope)).output(TaskSourcePreviewSchema),
  /**
   * Errors: `tasks.source_exists`, `tasks.source_limit`, `tasks.invalid_filter`,
   * `integrations.not_connected`, `integrations.api_credential_required` (`auto`).
   */
  create: oc
    .input(
      commandInput({
        ...scope,
        importMode: TaskImportModeSchema,
        ...mapping,
        defaultAssigneeAgentId: AgentIdSchema.nullable().optional(),
      }),
    )
    .output(link),
  /** Errors: as `create`. */
  update: oc
    .input(
      commandInput({
        ...byLink,
        patch: z.strictObject({
          importMode: TaskImportModeSchema.optional(),
          ...mapping,
          defaultAssigneeAgentId: AgentIdSchema.nullable().optional(),
          assignUpstream: z.boolean().optional(),
          paused: z.boolean().optional(),
        }),
      }),
    )
    .output(link),
  /**
   * Turning two-way or `pushAgentText` on needs `acknowledge` after its statement (§5.10.5); without
   * it the Core answers `rpc.invalid_input`, since it depends on what is on already. Errors:
   * `integrations.scope_missing`, `tasks.transport_read_only`.
   */
  setTwoWay: oc
    .input(
      commandInput({
        ...byLink,
        enabled: z.boolean(),
        pushAgentComments: z.boolean().optional(),
        pushAgentText: z.boolean().optional(),
        acknowledge: z.literal(true).optional(),
      }),
    )
    .output(link),
  /** Its tasks stay, unlinked (§5.10.7). */
  remove: oc.input(commandInput(byLink)).output(OkResultSchema),
  syncNow: oc.input(commandInput(byLink)).output(OkResultSchema),
};
