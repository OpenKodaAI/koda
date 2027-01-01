import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { KeyTextSchema } from '../text';
import { AgentMoodSchema } from './agent-parts';
import { ContextUsageSchema } from './context';
import { ProviderBrandSchema } from './provider';

/**
 * The status bar snapshot (L22 §3.1 with the §9.1 changes) and the live agent item of
 * `agents.live` (L10 §3.3, §5.6). Unknown values are `null` (AGENTS.md rule 12).
 */

const IsoTime = z.iso.datetime();
const Count = z.number().int().min(0);
const Usd = z.number().min(0);
const Percent = z.number().min(0).max(100);

export const PROCESS_CATEGORIES = ['main', 'renderer', 'core', 'agents', 'terminals'] as const;

/** What `sync_jobs` holds (L22 §5.6). */
export const SYNC_JOB_KINDS = [
  'forge',
  'knowledge',
  'integration-events',
  'task-sync',
  'host-log',
  'host-autonomy',
  'catalogue',
] as const;

export const UsageChipSchema = z.object({
  providerId: idSchema('prv'),
  brand: ProviderBrandSchema,
  name: z.string().max(80),
  plan: z.string().max(80).optional(),
  state: z.enum(['reported', 'stale', 'unknown']),
  windows: z
    .array(
      z.object({
        id: z.string().max(32),
        label: z.string().max(80),
        used: z.number().min(0).max(1).nullable(),
        resetsAt: IsoTime.nullable(),
        observedAt: IsoTime.nullable(),
      }),
    )
    .max(8),
});

export const StatusRunningSchema = z.object({
  agentId: idSchema('agt'),
  runId: idSchema('run'),
  sessionId: idSchema('ses'),
  conversationId: idSchema('cnv'),
  startedAt: IsoTime,
  activity: KeyTextSchema,
});

export const StatusSnapshotSchema = z.object({
  runningAgents: Count,
  running: z.array(StatusRunningSchema).max(200),
  needsYou: Count,
  todayTokens: Count,
  /** Billed money only (API keys); null = unknown (L22 §5.1). */
  todayCostUsd: Usd.nullable(),
  /** Subscription work at API prices: an estimate, never added to `todayCostUsd`. */
  todayEquivalentUsd: Usd.nullable(),
  today: z.object({
    inputTokens: Count,
    outputTokens: Count,
    cachedTokens: Count,
    requests: Count,
    cliTurns: Count,
    unpricedRequests: Count,
    estimatedRequests: Count,
    topModels: z
      .array(
        z.object({
          modelId: z.string().min(1).max(256),
          label: z.string().max(200),
          tokens: Count,
          billedUsd: Usd.nullable(),
          equivalentUsd: Usd.nullable(),
          share: z.number().min(0).max(1),
        }),
      )
      .max(3),
  }),
  branch: z.string().max(256).optional(),
  ci: z.enum(['passing', 'failing', 'pending', 'unknown']).optional(),
  worktreeId: z.string().max(64).optional(),
  /** Open terminals; null while nothing serves them (L20 is M6): unknown, never an invented 0. */
  terminals: Count.nullable(),
  ports: z
    .array(
      z.object({
        port: z.number().int().min(1).max(65_535),
        label: z.string().max(80),
        pid: z.number().int().min(0).nullable(),
        hostId: z.string().max(64).nullable(),
        /** Where this computer reaches a port of a host that a person opened (L24b §5.9). */
        localUrl: z.string().max(256).optional(),
      }),
    )
    .max(200)
    .nullable(),
  memoryBytes: Count.nullable(),
  cpuPercent: Percent.nullable(),
  processes: z
    .array(
      z.object({
        category: z.enum(PROCESS_CATEGORIES),
        bytes: Count,
        count: Count,
        cpuPercent: Percent.nullable(),
      }),
    )
    .max(5)
    .nullable(),
  /** Hosts online and paired (L23); null while no host source exists, never an invented 1/1. */
  hostsOnline: Count.nullable(),
  hostsTotal: Count.nullable(),
  sync: z.enum(['synced', 'syncing', 'offline', 'none']),
  syncDetail: z.object({
    lastSuccessAt: IsoTime.nullable(),
    failing: Count,
    jobs: z
      .array(
        z.object({
          kind: z.string().max(64),
          state: z.string().max(32),
          lastSuccessAt: IsoTime.nullable(),
        }),
      )
      .max(100),
  }),
  usage: z.array(UsageChipSchema).max(32),
  notificationsUnread: Count,
  guardrails: z.object({
    killSwitch: z.enum(['off', 'engaged']),
    sandbox: z.object({ target: z.string().max(64), status: z.string().max(32) }).nullable(),
    owedOnHosts: z
      .array(
        z.object({
          hostId: z.string().max(64),
          name: z.string().max(200),
          what: z.enum(['kill-switch', 'uninstall', 'pause', 'control']),
          count: Count,
        }),
      )
      .max(100),
  }),
  autonomousHosts: z
    .array(
      z.object({
        hostId: z.string().max(64),
        name: z.string().max(200),
        state: z.enum([
          'running-on-its-own',
          'linked',
          'likely-stopped-offline-limit',
          'paused-envelope',
        ]),
        installed: Count,
        lastSyncAt: IsoTime.nullable(),
        leaseEndsAt: IsoTime.nullable(),
      }),
    )
    .max(100),
  remote: z
    .object({ enabled: z.boolean(), devicesConnected: Count, state: z.string().max(32) })
    .optional(),
  version: z.string().max(64),
  sampledAt: IsoTime.nullable(),
});

/** `status.watch` items: `full` first, then `patch` with whole top-level fields (L22 §3.2). */
export const StatusWatchItemSchema = z.union([
  z.object({ seq: Count, full: StatusSnapshotSchema }),
  z.object({ seq: Count, patch: StatusSnapshotSchema.partial() }),
]);

/** `agents.live` item (L10 §3.3). */
export const AgentLiveItemSchema = z.object({
  seq: Count,
  agentId: idSchema('agt'),
  mood: AgentMoodSchema,
  /**
   * `MessageRef` of L10 §3.3: an `agent.activity.*` key with params (L00 §4.5), or null when idle.
   * The view mapper renders it into `Agent.activity` (a string).
   */
  activity: KeyTextSchema.nullable(),
  workingCount: Count,
  contextUsage: ContextUsageSchema.nullable(),
});

export type UsageChip = z.infer<typeof UsageChipSchema>;
export type StatusSnapshotEntity = z.infer<typeof StatusSnapshotSchema>;
export type StatusWatchItem = z.infer<typeof StatusWatchItemSchema>;
export type AgentLiveItem = z.infer<typeof AgentLiveItemSchema>;
