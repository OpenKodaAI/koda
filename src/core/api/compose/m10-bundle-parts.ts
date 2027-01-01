import { readFile } from 'node:fs/promises';
import * as z from 'zod';
import { ReasoningEffortSchema } from '@koda/contracts/entities/agent-parts';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { TrustedCheckout } from '../../code';
import type { IntegrationAccessRows } from '../../integrations';
import type { MemoryModule } from '../../memory';
import type { Secrets } from '../../secrets';
import { createLanguages, createProfileStore } from '../../settings';
import type { SkillsModule } from '../../skills';
import type { Blobs } from '../../storage';
import { resolveZone } from '../../usage';
import type { CoveredSigning } from './covered';
import type { M3Area } from './m3';
import { bundleLibrary } from './m10-bundle-library';
import { type HostLogins, bundleLogins, keepMode, loginOf } from './m10-bundle-logins';
import { bundleModels, type BundleModelsDeps } from './m10-bundle-models';
import { bundlePolicy, type PolicyRun } from './m10-bundle-policy';
import { bundleTools, type CarriedParts, type HostEnv } from './m10-bundle-tools';
import type { Kernel } from './types';

/**
 * What an agent takes to a host, for one run or for all runs of an automation (L24b §5.15,
 * §5.33.2). It is read from the owners at that moment, with the same checks as for a run here.
 */

/** The columns of an agent `a` and of its instructions `v`. */
export const AGENT_COLUMNS = `a.name, a.role, a.temperature, a.max_output_tokens, a.compact_policy,
    a.task_limit, a.max_steps_per_run, a.max_run_minutes, a.browser_profile,
    v.text as instructions`;
export const AGENT_TEXT = `left join agent_instruction_versions v on v.agent_id = a.id
      and v.version = a.instructions_version`;
export const AgentColumns = z.object({
  agent_id: z.string().transform((id) => id as `agt_${string}`),
  model_id: z.string(),
  effort: ReasoningEffortSchema.nullable(),
  name: z.string(),
  role: z.string(),
  temperature: z.number().nullable(),
  max_output_tokens: z.int().nullable(),
  compact_policy: z.string(),
  task_limit: z.int(),
  max_steps_per_run: z.int(),
  max_run_minutes: z.int(),
  browser_profile: z.string(),
  instructions: z.string().nullable(),
});
type AgentRow = z.infer<typeof AgentColumns>;
const MINUTE = 60_000;

export interface BundlePartsDeps extends Omit<BundleModelsDeps, 'clock' | 'login'> {
  m3: M3Area;
  signing: Pick<CoveredSigning, 'effective'>;
  secrets: Pick<Secrets, 'store' | 'redactor'>;
  skills: Pick<SkillsModule, 'carried'>;
  memory: Pick<MemoryModule, 'pins'>;
  connections: { carried: CarriedParts; policy: Pick<IntegrationAccessRows, 'grant'> };
  hostEnv(hostId: string): HostEnv;
  hostRuntime(hostId: string, kind: 'node' | 'uv'): Promise<void>;
  blobs: Pick<Blobs, 'pathOf'>;
  runtimes(): HostLogins;
}

/** For whom it is. */
export interface BundleSubject {
  row: AgentRow;
  place: PolicyRun;
  isExternal: boolean;
  worktreeId: string | null;
  profile?: TrustedCheckout['profile'] | undefined;
}
type Keep = (bytes: Uint8Array) => Promise<string>;

export function bundleParts(k: Kernel, deps: BundlePartsDeps) {
  const { db } = k;
  const { m3, secrets, connections } = deps;
  const models = bundleModels({ ...deps, clock: k.clock, login: bundleLogins(deps) });
  const policy = bundlePolicy(k, deps);
  const carried = bundleTools(k, {
    ...{ carried: connections.carried, registry: m3.tools.registry, env: deps.hostEnv },
    runtime: deps.hostRuntime,
    redactor: secrets.redactor,
    grant(integrationId, agentId) {
      const found = connections.policy.grant(integrationId, agentId);
      return found && { integrationId, access: found.access, requiresApproval: found.askFirst };
    },
  });
  const library = bundleLibrary({ ...deps, db });
  const lowered = keepMode(db);
  const profile = createProfileStore(k);
  const languages = createLanguages(k);
  const setting = (key: string) => {
    const value: unknown = k.settings.get(key);
    return typeof value === 'string' ? value : undefined;
  };

  function agentOf(
    row: AgentRow,
    permissionMode: RunBundleV1['agent']['permissionMode'],
  ): Omit<RunBundleV1['agent'], 'runtime'> {
    const { agent_id: id, name, role, temperature, max_output_tokens: longest, effort } = row;
    return {
      ...{ id, name, role, instructions: row.instructions ?? '' },
      locale: languages.agents(),
      timeZone: resolveZone(setting('timezone') ?? 'auto', k.clock.zone()),
      userName: profile.get()?.name ?? '',
      ...(temperature === null ? {} : { temperature }),
      ...(longest === null ? {} : { maxOutputTokens: longest }),
      compactPolicy: row.compact_policy === 'off' ? 'off' : 'auto',
      ...(effort === null ? {} : { effort }),
      permissionMode,
      limits: {
        ...{ taskLimit: row.task_limit, maxSteps: row.max_steps_per_run },
        maxRunMinutes: row.max_run_minutes,
      },
    };
  }

  return {
    /** The skills first: they can take a moment, and what follows is read in one go. */
    skills: ({ row, isExternal }: BundleSubject, keep: Keep) =>
      library.skills(row.agent_id, isExternal, keep),
    memory: library.memory,
    guardrails: policy.guardrails,
    permissions: policy.permissions,

    async rest(subject: BundleSubject, keep: Keep) {
      const { row, place, isExternal, worktreeId } = subject;
      const { runId, sessionId, hostId, isNext = false } = place;
      const agentId = row.agent_id;
      const native = policy.tools(place);
      const { credentialRefs, ...tools } = await carried(
        {
          ...{ runId, sessionId, agentId, hostId, worktreeId, isExternal, isNext },
          profileId: subject.profile?.id,
          tainted: m3.guardrails.policy.taint.state(sessionId) === 'tainted',
        },
        native,
        keep,
        (id) => readFile(deps.blobs.pathOf(id)),
      );
      const at = { runId, sessionId, agentId, hostId };
      const chain = await models({ ...at, modelId: row.model_id, steady: isNext });
      if (!isNext) lowered(runId, chain);
      // The program of its account can lower it, also for a run that does not exist yet.
      const mode =
        loginOf(chain)?.permissionMode ?? m3.guardrails.policy.guardrails.effectiveMode(runId);
      return {
        chain,
        /** What asks this desktop. */
        home: native.home,
        shared: {
          v: 1 as const,
          agent: {
            ...agentOf(row, mode),
            runtime: chain.models[0]?.profile.runtime ?? ('native' as const),
          },
          ...chain,
          credentialRefs: [...chain.credentialRefs, ...credentialRefs],
          tools,
        },
      };
    },

    budget(
      { agent_id: agentId, max_steps_per_run: maxTurns, max_run_minutes: minutes }: AgentRow,
      rootRunId: string,
    ): RunBundleV1['budget'] {
      const left = m3.safety.budgets.remaining({ rootRunId, agentId });
      return {
        ...{ runCapMicroUsd: left.runMicroUsd, periodCapMicroUsd: left.periodMicroUsd },
        ...{ runCapTokens: left.runTokens, basis: left.basis, maxTurns },
        maxWallMs: minutes * MINUTE,
      };
    },
  };
}
export type BundleParts = ReturnType<typeof bundleParts>;
