import * as z from 'zod';
import { AgentPermissionsSchema, AgentToolGrantsSchema } from '../entities/agent-parts';
import {
  EgressHostSchema,
  GuardrailLimitsSchema,
  GuardrailRuleSchema,
  TaintStateSchema,
} from '../entities/guardrails';
import { AgentRef, Label, Ms, Text } from './shared';

/** Paths that the person closed to every agent, beside the built-in ones of the host (R4886). */
const DeniedPaths = z.array(Text(1_024)).max(200);

/**
 * What the person said about commands without a sandbox on that host (L09 §5.10). Absent while they
 * said nothing: then the rule of its system counts.
 */
const UnsandboxedSchema = z.strictObject({ allowed: z.boolean(), acknowledged: z.boolean() });

/**
 * What the host decides with (L09 §5.20, L24b §5.33). The rules, the limits and the permissions
 * are those of the desktop, verified there; a host holds no rule of its own. `at` orders two
 * snapshots, and until a newer one arrives the host keeps the narrower of the two.
 */
export const PolicySnapshotV1Schema = z.strictObject({
  v: z.literal(1),
  at: Ms,
  killSwitch: z.boolean(),
  rules: z.array(GuardrailRuleSchema).max(2_000),
  limits: GuardrailLimitsSchema,
  egress: z.array(EgressHostSchema).max(2_000),
  denylistExtra: DeniedPaths,
  unsandboxed: UnsandboxedSchema.optional(),
  /** Each agent that may run there, with the permissions whose signature the desktop checked. */
  agents: z
    .array(
      z.strictObject({
        agentId: AgentRef,
        permissions: AgentPermissionsSchema,
        grants: AgentToolGrantsSchema,
      }),
    )
    .max(1_000),
});

/** The part of the policy that one run takes with it, and the state it starts in. */
export const RunGuardrailsSchema = z.strictObject({
  rules: z.array(GuardrailRuleSchema).max(2_000),
  limits: GuardrailLimitsSchema,
  egress: z.array(EgressHostSchema).max(2_000),
  denylistExtra: DeniedPaths,
  unsandboxed: UnsandboxedSchema.optional(),
  permissions: AgentPermissionsSchema,
  taint: z.strictObject({
    state: TaintStateSchema,
    sources: z.array(z.strictObject({ kind: Label, ref: Label.optional() })).max(64),
  }),
});

export type PolicySnapshotV1 = z.infer<typeof PolicySnapshotV1Schema>;
