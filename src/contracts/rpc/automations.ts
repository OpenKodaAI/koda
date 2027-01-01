import { oc } from '@orpc/contract';
import * as z from 'zod';
import { AgentPathSchema } from '../entities/agent-parts';
import {
  AutomationIdSchema,
  AutomationRunIdSchema,
  AutomationRunSchema,
  HostIdSchema,
  WorkspaceAutomationIdSchema,
} from '../entities/automation-runs';
import { HookSchemeSchema, TRIGGER_LIMITS } from '../entities/automation-trigger';
import {
  AUTOMATION_LIMITS,
  AutomationDetailSchema,
  AutomationDraftSchema,
  AutomationOverviewSchema,
  AutomationPatchSchema,
  AutomationSchema,
  HostCopiesSchema,
  HostInstallSchema,
  PrecheckArgvSchema,
} from '../entities/automations';
import { EventCatalogSchema } from '../entities/event-sources';
import { SecretValueSchema, SecureFormIdSchema } from '../entities/vault';
import { CursorSchema, OkResultSchema, commandInput, commandResult, page } from './common';

/**
 * `automations.*` (L18 §3.1, §3.2). `AutomationIdSchema` accepts an automation or a routine
 * (R4105). An unknown automation, routine or run answers `rpc.not_found` (R4123). Metadata with the
 * local-only cases: `automation-meta.ts`.
 */

export const AUTOMATION_RPC_LIMITS = {
  listMax: 200,
  runsMax: 100,
  upcomingMax: 20,
  previewMax: 10,
} as const;

const IsoTime = z.iso.datetime();
const byId = { id: AutomationIdSchema };
const byAutomation = { id: WorkspaceAutomationIdSchema };
const row = commandResult(AutomationSchema);
const started = commandResult(z.strictObject({ runId: AutomationRunIdSchema }));
const secret = commandResult(z.strictObject({ secret: SecretValueSchema }));

/** A JSON payload that stands in for the event or the webhook body. */
export const RunPayloadSchema = z
  .json()
  .refine(
    (payload) =>
      new TextEncoder().encode(JSON.stringify(payload)).length <= AUTOMATION_LIMITS.payloadBytes,
    { message: 'the payload is over 64 KB' },
  );

export const automationsContract = {
  /** Never returns a routine. A page closes before 512 KiB (R4109). */
  list: oc
    .input(
      z.strictObject({
        tab: z.enum(['all', 'scheduled', 'event', 'paused']).optional(),
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(AUTOMATION_RPC_LIMITS.listMax).optional(),
      }),
    )
    .output(page(AutomationSchema, AUTOMATION_RPC_LIMITS.listMax)),
  /** `sensitive`: the webhook address holds a token. */
  get: oc.input(z.strictObject(byId)).output(AutomationDetailSchema),
  runs: oc
    .input(
      z.strictObject({
        ...byId,
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(AUTOMATION_RPC_LIMITS.runsMax).optional(),
      }),
    )
    .output(page(AutomationRunSchema, AUTOMATION_RPC_LIMITS.runsMax)),
  overview: oc.input(z.strictObject({})).output(AutomationOverviewSchema),
  /** Soonest first. */
  upcoming: oc
    .input(
      z.strictObject({
        /** Default 5. */
        count: z.int().min(1).max(AUTOMATION_RPC_LIMITS.upcomingMax).optional(),
      }),
    )
    .output(
      z
        .array(z.strictObject({ automationId: AutomationIdSchema, at: IsoTime }))
        .max(AUTOMATION_RPC_LIMITS.upcomingMax),
    ),
  eventCatalog: oc.input(z.strictObject({})).output(EventCatalogSchema),
  /** Text still being typed is not an error: `valid` says whether the schedule can be saved. */
  previewSchedule: oc
    .input(
      z.strictObject({
        cron: z.string().max(TRIGGER_LIMITS.cronMax),
        tz: z.string().max(TRIGGER_LIMITS.tzMax),
        count: z.int().min(1).max(AUTOMATION_RPC_LIMITS.previewMax).optional(),
      }),
    )
    .output(
      z.strictObject({
        next: z.array(IsoTime).max(AUTOMATION_RPC_LIMITS.previewMax),
        valid: z.boolean(),
      }),
    ),
  /**
   * Errors: `automation.invalid_cron`, `automation.invalid_tz`, `automation.unknown_event`,
   * `automation.invalid_filter`, `automation.limit_reached`, `automation.max_time_range`,
   * `automation.precheck_invalid`, `automation.agent_missing`, `agent.archived`.
   */
  create: oc.input(commandInput(AutomationDraftSchema.shape)).output(row),
  /** Errors: as `create`. A routine is edited with `routines.update`. */
  update: oc.input(commandInput({ ...byAutomation, patch: AutomationPatchSchema })).output(row),
  /**
   * `controlOwed`: it runs on a host that has not heard yet. Errors: `automation.agent_missing`,
   * `automation.needs_confirmation`, `agent.archived`, `integrations.account_expired`,
   * `secret.not_found`.
   */
  setEnabled: oc
    .input(commandInput({ ...byId, enabled: z.boolean() }))
    .output(commandResult(AutomationSchema.extend({ controlOwed: z.boolean() }))),
  /** The copy is off, with a new address and secret. Errors: `automation.limit_reached`. */
  duplicate: oc
    .input(commandInput({ ...byId, name: AutomationDraftSchema.shape.name }))
    .output(row),
  delete: oc.input(commandInput(byAutomation)).output(OkResultSchema),
  /**
   * `payload` is for event and webhook triggers. Errors: `automation.already_running`,
   * `automation.rate_limited`, `automation.disabled_agent`, `automation.agent_missing`,
   * `agent.archived`, `guardrail.killed`, `host.offline`.
   */
  runNow: oc.input(commandInput({ ...byId, payload: RunPayloadSchema.optional() })).output(started),
  /** A run that delivers nowhere. Errors: as `runNow`. */
  test: oc.input(commandInput(byId)).output(started),
  /** Errors: `automation.run_not_active`. */
  cancelRun: oc.input(commandInput({ runId: AutomationRunIdSchema })).output(OkResultSchema),
  /** `null` removes it. Errors: `automation.precheck_invalid`. */
  setPrecheck: oc
    .input(
      commandInput({
        ...byId,
        argv: PrecheckArgvSchema.nullable(),
        cwd: AgentPathSchema.optional(),
      }),
    )
    .output(row),
  /** Errors: the reveal rules of L03 (`vault.locked`, `secret.not_found`, `core.no_host`). */
  revealWebhookSecret: oc.input(commandInput(byId)).output(secret),
  /** The old secret stops verifying at once (R4134). Errors: as `revealWebhookSecret`. */
  rotateWebhookSecret: oc.input(commandInput(byId)).output(secret),
  /** The sender's own secret, typed in a Secure Form. Errors: `secret.not_found`. */
  setWebhookSecret: oc
    .input(commandInput({ ...byId, secretFormId: SecureFormIdSchema, scheme: HookSchemeSchema }))
    .output(row),
  /** Posts a signed sample to its own address. Starts no run and keeps no row (R4112). */
  sendTestDelivery: oc.input(commandInput(byId)).output(
    commandResult(
      z.strictObject({
        /** The HTTP status the listener answered. */
        status: z.int().min(100).max(599),
        /** The step of L18 §4.3 that refused it. */
        step: z.int().min(1).max(10).optional(),
        /** Whether the filter accepted the sample. */
        matched: z.boolean(),
      }),
    ),
  ),
  /** What goes to the host with it, and what keeps it here. Errors: `automation.host_not_autonomous`. */
  hostCopies: oc.input(z.strictObject({ ...byId, hostId: HostIdSchema })).output(HostCopiesSchema),
  /**
   * Errors: `automation.host_not_autonomous`, `automation.not_installable` (`params.reason`),
   * `host.offline`.
   */
  installOnHost: oc
    .input(commandInput({ ...byId, hostId: HostIdSchema, copyKnowledge: z.boolean().optional() }))
    .output(commandResult(HostInstallSchema)),
  /** Errors: `automation.not_installed`. */
  uninstallFromHost: oc.input(commandInput(byId)).output(commandResult(HostInstallSchema)),
};
