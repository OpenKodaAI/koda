import { oc } from '@orpc/contract';
import * as z from 'zod';
import { AgentIdSchema } from '../entities/agent-parts';
import { AccountIdSchema } from '../entities/integrations';
import {
  LinkedSourceSchema,
  OutboxIdSchema,
  TaskConflictFieldSchema,
  TaskSourceIdSchema,
  TaskSyncFieldSchema,
} from '../entities/task-sync';
import { TASK_LIMITS, TaskIdSchema, TaskSchema } from '../entities/tasks';
import { idSchema } from '../schemas/ids';
import { OkResultSchema, commandInput, commandResult } from './common';

/** The `tasks.*` commands about work that lives in another product (L17 §3.2, §5.10). */

const byTask = { id: TaskIdSchema };
const task = commandResult(TaskSchema);

export const externalTasks = {
  /** Never starts a run. Errors: `tasks.already_imported`, `tasks.agent_not_found`, L20 forge errors. */
  importIssue: oc
    .input(
      commandInput({
        repoId: idSchema('rep'),
        number: z.int().positive(),
        assigneeAgentId: AgentIdSchema.optional(),
      }),
    )
    .output(task),
  /**
   * `ref` is a key, a URL or an id. Never starts a run. Errors: `tasks.already_imported`,
   * `tasks.external_not_found`, `tasks.external_unparseable`, `integrations.not_connected`.
   */
  importExternal: oc
    .input(
      commandInput({
        source: LinkedSourceSchema,
        accountId: AccountIdSchema,
        ref: z.string().trim().min(1).max(2_048),
        assigneeAgentId: AgentIdSchema.optional(),
        linkId: TaskSourceIdSchema.optional(),
      }),
    )
    .output(task),
  /** Errors: `tasks.not_found`, `tasks.not_external`. */
  unlinkExternal: oc.input(commandInput(byTask)).output(task),
  /**
   * Values held for the user (§5.10.5). Without `outboxIds`: every held one of the task. Errors:
   * `tasks.not_found`, `tasks.push_not_found`.
   */
  resolvePush: oc
    .input(
      commandInput({
        ...byTask,
        outboxIds: z.array(OutboxIdSchema).min(1).max(500).optional(),
        action: z.enum(['push', 'discard']),
        edited: z
          .strictObject({
            field: TaskSyncFieldSchema,
            value: z.string().max(TASK_LIMITS.descriptionMax),
          })
          .optional(),
      }).refine((input) => input.action === 'push' || input.edited === undefined, {
        path: ['edited'],
        message: 'only a push can carry an edited value',
      }),
    )
    .output(task),
  /** Errors: `tasks.not_found`, `tasks.no_conflict`. */
  resolveConflict: oc
    .input(
      commandInput({
        ...byTask,
        field: TaskConflictFieldSchema,
        keep: z.enum(['upstream', 'koda']),
      }),
    )
    .output(task),
  /** Reads branches, pull requests and links again. Errors: none. */
  rebuildDevelopment: oc.input(commandInput({})).output(OkResultSchema),
};
