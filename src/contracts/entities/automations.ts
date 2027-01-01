import * as z from 'zod';
import { ErrorCodeSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import { AgentIdSchema, AgentPathSchema } from './agent-parts';
import {
  AUTOMATION_SUMMARY_MAX,
  AutomationIdSchema,
  AutomationRunSchema,
  HostIdSchema,
  RoutineIdSchema,
} from './automation-runs';
import { HookSchemeSchema, RoutineTriggerSchema, TriggerInputSchema } from './automation-trigger';
import { ConversationIdSchema } from './conversation';
import { ModelIdSchema } from './model';
import { RunIdSchema } from './session';

/** Automations and routines (L18 §2.1, §3, §4.1, §5.15, §9). Their runs are in `automation-runs.ts`. */

/** L18 §2.1, §3 bounds. */
export const AUTOMATION_LIMITS = {
  nameMax: 80,
  descriptionMax: 500,
  promptMax: 20_000,
  destinationLabelMax: 80,
  automations: 500,
  routinesPerAgent: 20,
  /** Runs embedded in each row of `automations.list` (finding F10). */
  runsInList: 10,
  summaryMax: AUTOMATION_SUMMARY_MAX,
  minRunSeconds: 120,
  /** A guard only: the real ceiling is L09 §5.14's (`automation.max_time_range`). */
  maxRunSeconds: 604_800,
  runsPerHourMax: 200,
  precheckArgs: 16,
  payloadBytes: 65_536,
} as const;

const IsoTime = z.iso.datetime();
const Count = z.int().min(0);

export const PrecheckArgvSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(4_096)
      .refine((arg) => !arg.includes('\0')),
  )
  .min(1)
  .max(AUTOMATION_LIMITS.precheckArgs);
/** A program that decides whether to run. Written on this computer only (§5.9, §7). */
export const PrecheckSchema = z.strictObject({
  argv: PrecheckArgvSchema,
  cwd: AgentPathSchema.optional(),
});

export const DestinationKindSchema = z.enum(['conversation', 'inbox', 'none']);
export const DestinationSchema = z.strictObject({
  kind: DestinationKindSchema,
  label: z.string().max(AUTOMATION_LIMITS.destinationLabelMax),
  conversationId: ConversationIdSchema.optional(),
});
export const DestinationInputSchema = z
  .strictObject({
    kind: DestinationKindSchema,
    label: z.string().max(AUTOMATION_LIMITS.destinationLabelMax).optional(),
    conversationId: ConversationIdSchema.optional(),
  })
  .refine((d) => (d.kind === 'conversation') === (d.conversationId !== undefined), {
    path: ['conversationId'],
    message: 'only a conversation destination names a conversation',
  });

const Name = z.string().trim().min(1).max(AUTOMATION_LIMITS.nameMax);
const Description = z.string().max(AUTOMATION_LIMITS.descriptionMax);
const Prompt = z
  .string()
  .max(AUTOMATION_LIMITS.promptMax)
  .refine((text) => text.trim().length > 0, 'required');

const editable = {
  name: Name,
  description: Description.optional(),
  agentId: AgentIdSchema,
  prompt: Prompt,
  trigger: TriggerInputSchema,
  destination: DestinationInputSchema.optional(),
  /** Null: the agent's own model. */
  modelId: ModelIdSchema.nullable().optional(),
  maxRunSeconds: z
    .int()
    .min(AUTOMATION_LIMITS.minRunSeconds)
    .max(AUTOMATION_LIMITS.maxRunSeconds)
    .optional(),
  maxRunsPerHour: z.int().min(1).max(AUTOMATION_LIMITS.runsPerHourMax).optional(),
  skipIfUnchanged: z.boolean().optional(),
  /** Where it runs while this computer is on. Installing it there is `installOnHost`. */
  hostId: HostIdSchema.nullable().optional(),
  /** Its presence, even as null, makes the call local-only (§3.2). */
  precheck: PrecheckSchema.nullable().optional(),
};

/** `automations.create`, `routines.create`. */
export const AutomationDraftSchema = z.strictObject({
  ...editable,
  enabled: z.boolean().optional(),
  /** An agent wrote the text and the person confirms it (§5.15). Local-only. */
  confirmAuthor: z.boolean().optional(),
});

/** `automations.update`, `routines.update`. An absent field is left alone. */
export const AutomationPatchSchema = z
  .strictObject({
    ...editable,
    /** The next run starts without the notes of the last one (§5.8). */
    resetHandoff: z.literal(true).optional(),
    confirmAuthor: z.boolean().optional(),
  })
  .partial();

export const PausedReasonSchema = z.enum([
  'user',
  'failures',
  'agent-missing',
  'agent-archived',
  'needs-confirmation',
  'integration',
  'secret',
  'import',
]);

/** The copy a host keeps (L18 §3.1, L24b §4.8). `controlOwed`: the host has not heard yet. */
export const HostInstallSchema = z.strictObject({
  hostId: HostIdSchema,
  state: z.enum(['installing', 'installed', 'uninstall_owed', 'desktop']),
  revInstalled: z.int().min(1).nullable(),
  revWanted: z.int().min(1),
  desktopFires: z.boolean(),
  lastHostRunAt: IsoTime.nullable(),
  desired: z.enum(['installed', 'paused', 'removed']),
  desiredReason: z.string().max(64).optional(),
  observed: z.strictObject({ pausedReason: z.string().max(64), at: IsoTime }).optional(),
  controlOwed: z.boolean(),
  /** Since when the host does something else than what is wanted. */
  owedSince: IsoTime.optional(),
  /** Why the newest version of it is not there. */
  error: ErrorCodeSchema.optional(),
  /** The last time that the host said what it has. */
  lastSyncAt: IsoTime.nullable(),
  leaseEndsAt: IsoTime.nullable().optional(),
});

/** Why an automation cannot go to a host (L18 §5.13.1). */
export const HOST_REFUSALS = [
  ...(['desktop_events', 'runtime_unavailable', 'provider_unreachable'] as const),
  ...(['integration_not_allowed_on_host', 'precheck_path', 'not_confirmed'] as const),
  ...(['installed_elsewhere', 'removal_owed'] as const),
] as const;
/**
 * What an account of the agent does on a host that works alone (L16 §5.11). `grant`: the host has a
 * sign-in of its own. `copy`: a copy of its key is there. `allow`: it could be, when the person
 * allows it. `sign-in`: the host needs one of its own. `here`: its tools wait for this computer.
 * `never`: it cannot work there, and the automation stays here because of it.
 */
export const HOST_WAYS = ['grant', 'copy', 'allow', 'sign-in', 'here', 'never'] as const;

/** What a host gets with an automation, before the person says yes to it (L18 §5.13.6). */
export const HostCopiesSchema = z.strictObject({
  /** Without one it can be installed now. */
  refusal: z.enum(HOST_REFUSALS).optional(),
  memory: z.strictObject({ entries: Count, bytes: Count }),
  /** Everything that the agent knows. Only what is `onHosts` goes, and only when it was asked for. */
  knowledge: z
    .array(
      z.strictObject({
        itemId: idSchema('kno'),
        name: z.string().max(4_096),
        bytes: Count,
        onHosts: z.boolean(),
      }),
    )
    .max(1_000),
  accounts: z
    .array(
      z.strictObject({
        ...{ integrationId: z.string().max(64), accountId: idSchema('acc') },
        ...{ label: z.string().max(600), way: z.enum(HOST_WAYS) },
      }),
    )
    .max(1_000),
  /** MCP servers of the agent that are not on this host. Their tools wait for this computer. */
  servers: z.array(z.string().max(200)).max(1_000),
  /** Models that would take over here and cannot be reached from the host. */
  models: z.array(ModelIdSchema).max(100),
});

export const AuthorSchema = z.enum(['user', 'agent']);
const authored = {
  author: AuthorSchema,
  /** The run whose agent wrote it last. */
  authorRunId: RunIdSchema.optional(),
};

const definition = {
  name: z.string().min(1).max(AUTOMATION_LIMITS.nameMax),
  description: Description,
  trigger: RoutineTriggerSchema,
  destination: DestinationSchema,
  enabled: z.boolean(),
  pausedReason: PausedReasonSchema.optional(),
  modelId: ModelIdSchema.optional(),
  maxRunSeconds: z.int().min(1),
  maxRunsPerHour: z.int().min(1).max(AUTOMATION_LIMITS.runsPerHourMax),
  skipIfUnchanged: z.boolean(),
  precheck: PrecheckSchema.optional(),
  hostId: HostIdSchema.optional(),
  runsOnHost: z.boolean(),
  hostInstall: HostInstallSchema.optional(),
  /**
   * Event triggers: the path in use now and the message key of its usual delay (§5.7.1). Absent
   * while no path brings the events, such as without a connected account.
   */
  eventDelivery: z
    .strictObject({
      mode: z.enum(['auto', 'poll', 'webhook', 'stream']),
      active: z.enum(['poll', 'webhook', 'stream']),
      latencyKey: z.string().max(200),
      /** The pace of the polls. Absent for the other paths and where another place polls. */
      pollSeconds: z.int().min(1).optional(),
    })
    .optional(),
  nextRunAt: IsoTime.optional(),
  createdAt: IsoTime,
  updatedAt: IsoTime,
  ...authored,
};

/** One row of `automations.*`. A routine read through them has its `rtn_` id here. */
export const AutomationSchema = z.strictObject({
  id: AutomationIdSchema,
  agentId: AgentIdSchema.nullable(),
  prompt: z.string().max(AUTOMATION_LIMITS.promptMax),
  /** Newest first. `automations.runs` pages the rest. */
  runs: z.array(AutomationRunSchema).max(AUTOMATION_LIMITS.runsInList),
  ...definition,
});

/** The address holds a token, so only `automations.get` returns it and it is never logged. */
export const AutomationWebhookSchema = z.strictObject({
  url: z.string().max(2_048),
  reachability: z.enum(['local', 'tunnel', 'relay', 'host']),
  scheme: HookSchemeSchema,
});

export const AutomationDetailSchema = AutomationSchema.extend({
  webhook: AutomationWebhookSchema.optional(),
  schedule: z.strictObject({ next: z.array(IsoTime).max(10) }).optional(),
});

/** `routines.*`: the same row in the words of the agent's screen. */
export const RoutineSchema = z.strictObject({
  id: RoutineIdSchema,
  agentId: AgentIdSchema,
  instruction: z.string().max(AUTOMATION_LIMITS.promptMax),
  lastRunAt: IsoTime.optional(),
  ...definition,
});

/** `automations.overview`. No finished run this week: there is no rate. */
export const AutomationOverviewSchema = z.strictObject({
  active: Count,
  runsThisWeek: Count,
  successRate: z.number().min(0).max(1).optional(),
  /** A scheduled time of the last seven days passed while Koda was not running (L18 §5.4). */
  missedWhileOff: z.boolean(),
  /** The system refused the last wake timer, although `automations.wakeToRun` is on (L18 §6). */
  wakeFailed: z.literal(true).optional(),
});

export type AutomationDraft = z.infer<typeof AutomationDraftSchema>;
export type AutomationPatch = z.infer<typeof AutomationPatchSchema>;
export type PausedReason = z.infer<typeof PausedReasonSchema>;
export type HostInstall = z.infer<typeof HostInstallSchema>;
export type HostCopies = z.infer<typeof HostCopiesSchema>;
export type HostRefusal = (typeof HOST_REFUSALS)[number];
export type HostWay = (typeof HOST_WAYS)[number];
export type Automation = z.infer<typeof AutomationSchema>;
export type AutomationDetail = z.infer<typeof AutomationDetailSchema>;
export type AutomationWebhook = z.infer<typeof AutomationWebhookSchema>;
export type AutomationOverview = z.infer<typeof AutomationOverviewSchema>;
export type Routine = z.infer<typeof RoutineSchema>;
