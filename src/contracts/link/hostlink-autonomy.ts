import { oc } from '@orpc/contract';
import * as z from 'zod';
import { AutomationIdSchema, AutomationRunIdSchema } from '../entities/automation-runs';
import { InstallIdSchema } from '../entities/hosts';
import {
  AutomationIntakeV1Schema,
  AutomationSpecV1Schema,
  HostAutomationRunSchema,
  InstallContentV1Schema,
  InstallDesiredV1Schema,
  InstallObservedV1Schema,
} from './automations';
import { PolicySnapshotV1Schema } from './policy';
import {
  AgentRef,
  CallIdSchema,
  CredentialKindSchema,
  CredentialRefSchema,
  LINK_LIMITS,
  Label,
  Micro,
  Ms,
  OkSchema,
  pageOf,
  Text,
} from './shared';

/** "Run on its own": the vault and the installs of a host (L24b §5.33). */
const controlId = CallIdSchema;
const none = z.strictObject({});

export const hostAutonomy = {
  autonomy: {
    /** Errors: `host.installs_remain` while an install is not removed. */
    set: oc
      .input(
        z.strictObject({
          enabled: z.boolean(),
          orphanAfterMs: Ms.nullable(),
          envelope: z.strictObject({
            agentDay: z.record(AgentRef, Micro),
            workspaceMonth: Micro,
            /**
             * When the day and the month of these amounts began, by the clock of the desktop
             * (`policy.at` is its time now). Absent from an older desktop: they hold in every period.
             */
            since: z.strictObject({ agentDay: Ms, workspaceMonth: Ms }).optional(),
            /** What every day and month after those gives. */
            next: z
              .strictObject({ agentDay: z.record(AgentRef, Micro), workspaceMonth: Micro })
              .optional(),
          }),
          webhookBind: z
            .strictObject({ port: z.int().min(1).max(65_535), baseUrl: Text(2_048) })
            .optional(),
          rotateKey: z.boolean().optional(),
          policy: PolicySnapshotV1Schema,
        }),
      )
      .output(OkSchema.extend({ vaultKey: z.enum(['created', 'present', 'rotated']) })),
  },
  vault: {
    /** Errors: `vault.key_file_insecure`. */
    put: oc
      .input(
        z.strictObject({
          ref: CredentialRefSchema,
          kind: CredentialKindSchema.exclude(['vault-fill']),
          value: Text(65_536),
          scope: z.array(AutomationIdSchema).min(1).max(1_000),
          expiresAt: Ms.optional(),
          oauth: z
            .strictObject({
              grantId: Label,
              tokenUrl: Text(2_048).startsWith('https://'),
              client: z.strictObject({ id: Text(512), secret: Text(4_096).optional() }),
              accessExpiresAt: Ms.nullable(),
            })
            .optional(),
        }),
      )
      .output(OkSchema),
    delete: oc
      .input(z.strictObject({ refs: z.array(CredentialRefSchema).max(1_000) }))
      .output(OkSchema),
    list: oc.input(none).output(
      z.strictObject({
        entries: z
          .array(
            z.strictObject({
              ref: CredentialRefSchema,
              kind: CredentialKindSchema,
              scope: z.array(AutomationIdSchema).max(1_000),
              expiresAt: Ms.nullable(),
              updatedAt: Ms,
            }),
          )
          .max(1_000),
      }),
    ),
  },
  automations: {
    /** All of the installs of this desktop, both ways in one call (R78). */
    reconcile: oc
      .input(z.strictObject({ desired: z.array(InstallDesiredV1Schema).max(1_000), now: Ms }))
      .output(
        z.strictObject({
          observed: z.array(InstallObservedV1Schema).max(1_000),
          needsTemplate: z.array(InstallIdSchema).max(1_000),
          /** The clock of the host, so its times can be read on the one of the desktop. */
          now: Ms,
        }),
      ),
    /** Errors: `host.install_stale`, `host.install_tombstoned`, `host.bundle_too_large`. */
    putTemplate: oc
      .input(
        z.strictObject({
          installId: InstallIdSchema,
          content: InstallContentV1Schema,
          /** What the runs before left for the next one. */
          handoff: AutomationSpecV1Schema.shape.handoff,
          /** Only for an install that the host never had. */
          intake: AutomationIntakeV1Schema.optional(),
        }),
      )
      .output(OkSchema),
    runNow: oc
      .input(
        z.strictObject({
          installId: InstallIdSchema,
          controlId,
          kind: z.enum(['run_now', 'test']),
        }),
      )
      .output(OkSchema.extend({ arnId: AutomationRunIdSchema })),
    runsAfter: oc
      .input(
        z.strictObject({
          cursor: Label.optional(),
          limit: pageOf(LINK_LIMITS.automationRunsPage),
        }),
      )
      .output(
        z.strictObject({
          rows: z.array(HostAutomationRunSchema).max(LINK_LIMITS.automationRunsPage),
          cursor: Label.nullable(),
        }),
      ),
  },
};
