import { oc } from '@orpc/contract';
import * as z from 'zod';
import { OnboardingStatusSchema, UserSchema } from '../entities/profile';
import { ActivitySchema, CoreStateSchema } from '../host-bridge';
import { PrincipalSchema } from '../schemas/principal';
import { AgentPageSchema } from './agents';
import { ConversationPageSchema } from './conversations';
import { OkSchema, commandInput, commandResult } from './feed';
import { SettingsAllSchema } from './settings';

const IsoTime = z.iso.datetime();
const Version = z.string().min(1).max(64);
const NoInput = z.strictObject({});

/** Liveness and round-trip check. */
export const ping = oc
  .input(z.strictObject({ nonce: z.string().max(64).optional() }))
  .output(z.object({ ok: z.literal(true), nonce: z.string().optional(), at: IsoTime }));

/** L01 §3.3 `system.info` (local-only). */
export const SystemInfoSchema = z.object({
  coreVersion: z.string(),
  contractVersion: z.string(),
  dataDir: z.string(),
  /** Id of the newest applied migration; null on a database with none. */
  schemaHead: z.string().nullable(),
  platform: z.string(),
  node: z.string(),
  electron: z.string().optional(),
  safeMode: z.boolean(),
});

export const info = oc.input(NoInput).output(SystemInfoSchema);

/** Who is calling `system.hello` (L01 §3.3). */
export const HelloClientSchema = z.strictObject({
  kind: z.enum(['desktop', 'pwa', 'host', 'dev']),
  version: Version,
});

export const HelloInputSchema = z.strictObject({
  contractVersion: Version,
  client: HelloClientSchema,
});

/**
 * L01 §3.3 `system.hello` output; also `system.boot.hello`. `buildId` (git commit + build number,
 * L29) and `dataEpoch` (`kernel_meta` `data.epoch`, L02 §5.8) are part of the M1 hello; they are
 * optional only until P1's compose provides them (the M0 Core omits them). A client that sees a
 * different `instanceId` or `dataEpoch` than it cached drops its state (L01 §5.4).
 */
export const HelloSchema = z.object({
  contractVersion: z.string(),
  coreVersion: z.string(),
  buildId: z.string().max(128).optional(),
  instanceId: z.string(),
  dataEpoch: z.string().max(64).optional(),
  coreEpoch: z.number().int().min(0),
  changeSeqHead: z.number().int().min(0),
  /** `<procedure>@<since>` for every procedure this Core serves, stubs left out (L01 §5.9). */
  capabilities: z.array(z.string()),
  safeMode: z.boolean(),
  principal: PrincipalSchema,
});

/** Fails `contract.incompatible { core, client }` when the versions differ (L01 §5.9). */
export const hello = oc.input(HelloInputSchema).output(HelloSchema);

/** `system.boot.sidebar`: the first pages of L10 `agents.list` and L06 `conversations.list`. */
export const BootSidebarSchema = z.object({
  agents: AgentPageSchema,
  conversations: ConversationPageSchema,
});

/**
 * L01 §3.3 `system.boot`: one round trip for first paint. `settings` = L26 `settings.all`,
 * `onboarding` = L26 `onboarding.status`, `profile` = L26 `profile.get`, `sidebar` = first pages
 * of `agents.list` and `conversations.list` (default filters), `status` = L22's snapshot, `null`
 * until M3. The renderer seeds each part under its own query key (L30 §5.8).
 */
export const BootSchema = z.object({
  hello: HelloSchema,
  settings: SettingsAllSchema,
  onboarding: OnboardingStatusSchema,
  profile: UserSchema,
  sidebar: BootSidebarSchema,
  status: z.null(),
});

export const boot = oc.input(NoInput).output(BootSchema);

/** L01 §3.3 `system.health`. */
export const HealthSchema = z.object({
  state: CoreStateSchema,
  uptimeMs: z.number().min(0),
  eventLoopLagMs: z.number().min(0),
  /** Write transactions waiting for the single writer (L02 §5.3). */
  dbWriterQueue: z.number().int().min(0),
  activeStreams: z.number().int().min(0),
});

export const health = oc.input(NoInput).output(HealthSchema);

/** L01 §5.5 `Activity`; run counts are 0 until M3 (runs). */
export const activity = oc.input(NoInput).output(ActivitySchema);

/** L01 §3.3 `system.leaveSafeMode`: main restarts the Core normally (L01 §4.1). */
export const leaveSafeMode = oc.input(commandInput({})).output(commandResult(OkSchema));

/**
 * The frozen `system.v1.*` subset (L01 §3.3, §5.9): exempt from the contract-version check, so a
 * `host:` client of any version may call it. These schemas never change; a successor is `v2`.
 * `listRuns` and `stopRuns` joined at M3 with L06 runs.
 */
export const V1VersionSchema = z.object({
  coreVersion: z.string(),
  contractVersion: z.string(),
  buildId: z.string(),
  platform: z.string(),
  arch: z.string(),
});

export const V1MetricsSchema = z.object({
  uptimeMs: z.number().min(0),
  rssBytes: z.number().int().min(0),
  cpuPercent: z.number().min(0),
  eventLoopLagMs: z.number().min(0),
  runningRuns: z.number().int().min(0),
  /** `null` when the volume cannot be measured. */
  diskFreeBytes: z.number().int().min(0).nullable(),
});

/** `system.v1.listRuns` (L01 §3.3; M3 with L06 runs). Frozen: plain strings, no id refinement. */
export const V1ListRunsInputSchema = z.strictObject({
  states: z
    .array(z.enum(['running', 'waiting', 'queued', 'held']))
    .max(4)
    .optional(),
});
export const V1RunsSchema = z.object({
  items: z
    .array(
      z.object({
        runId: z.string(),
        sessionId: z.string(),
        agentId: z.string(),
        state: z.string(),
        startedAt: z.string().nullable(),
      }),
    )
    .max(500),
});

/** `system.v1.stopRuns` (absent `runIds` = all; L06 stop with reason `user`). */
export const V1StopRunsInputSchema = z.strictObject({
  runIds: z.array(z.string().min(1).max(64)).max(500).optional(),
  idempotencyKey: z.string().max(64).optional(),
});
export const V1StopRunsSchema = z.object({ stopped: z.number().int().min(0) });

export const v1 = {
  version: oc.input(NoInput).output(V1VersionSchema),
  metrics: oc.input(NoInput).output(V1MetricsSchema),
  listRuns: oc.input(V1ListRunsInputSchema).output(V1RunsSchema),
  stopRuns: oc.input(V1StopRunsInputSchema).output(V1StopRunsSchema),
};
