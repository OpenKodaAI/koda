import { oc } from '@orpc/contract';
import * as z from 'zod';
import { AgentIdSchema } from '../entities/agent-parts';
import { ConnectionIdSchema } from '../entities/provider';
import {
  AgentUsageStatsSchema,
  AlertThresholdSchema,
  CostSubjectSchema,
  ProviderLimitsSchema,
  ReportFilterSchema,
  SESSION_USAGE_STATUSES,
  SessionStepSchema,
  SessionUsageRowSchema,
  UsageAlertRuleSchema,
  UsagePointSchema,
  UsageReportSchema,
  UsageSchema,
} from '../entities/reports';
import { SessionIdSchema } from '../entities/session';
import { BlobIdSchema } from '../entities/storage';
import { CursorSchema, commandInput, commandResult, page } from './common';

/**
 * `reports.*` and the M8 part of `usage.*` (L21 §3). They read on a reader thread. Each one may
 * answer `usage.report_timeout`. Metadata: `report-meta.ts`.
 */

const filter = ReportFilterSchema.shape;

export const reportsContract = {
  /** Errors: `usage.invalid_filter`. */
  usage: oc.input(ReportFilterSchema).output(UsageReportSchema),
  /** One row of a breakdown over time. Errors: `usage.invalid_filter`. */
  series: oc
    .input(
      z.strictObject({
        ...filter,
        dimension: z.enum(['provider', 'model', 'agent', 'project']),
        id: z.string().min(1).max(256),
      }),
    )
    .output(z.array(UsagePointSchema).max(90)),
  /** Newest first. Errors: `usage.invalid_filter`. */
  sessions: oc
    .input(
      z.strictObject({
        ...filter,
        status: z.enum(SESSION_USAGE_STATUSES).optional(),
        query: z.string().trim().max(200).optional(),
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(100).default(50),
      }),
    )
    .output(page(SessionUsageRowSchema, 100)),
  /** `overhead` is the work of the session outside its steps. Errors: `usage.not_found`. */
  sessionSteps: oc
    .input(z.strictObject({ sessionId: SessionIdSchema }))
    .output(
      z.strictObject({ steps: z.array(SessionStepSchema).max(10_000), overhead: UsageSchema }),
    ),
  limits: oc.input(z.strictObject({})).output(z.array(ProviderLimitsSchema).max(64)),
  /** One line for each ledger row. `truncated`: older rows of the range are already deleted. */
  export: oc.input(commandInput({ ...filter, format: z.literal('csv') })).output(
    commandResult(
      z.strictObject({
        blobId: BlobIdSchema,
        rows: z.int().min(0),
        truncated: z.boolean(),
      }),
    ),
  ),
};

export const usageReportsContract = {
  /** The last seven days of one agent. Errors: `usage.invalid_filter`. */
  agentStats: oc.input(z.strictObject({ agentId: AgentIdSchema })).output(AgentUsageStatsSchema),
  /** `truncated`: rows of this work may be deleted. Work without a call has cost nothing yet. */
  costOf: oc.input(CostSubjectSchema).output(UsageSchema.extend({ truncated: z.boolean() })),
  /** Errors: `usage.invalid_filter`. */
  setAlertRule: oc
    .input(
      commandInput({
        providerId: ConnectionIdSchema,
        enabled: z.boolean().optional(),
        threshold: AlertThresholdSchema.optional(),
      }),
    )
    .output(commandResult(UsageAlertRuleSchema)),
};
