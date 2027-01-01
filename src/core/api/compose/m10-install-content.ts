import type { InstallTriggerV1 } from '@koda/contracts/link/automations';
import type { RunTemplateV1 } from '@koda/contracts/link/run-bundle';
import type { Built, InstallsDeps } from '../../hosts';
import { API_SOURCES } from '../../integrations';
import { isKodaError, KodaError } from '../../kernel';
import type { HostWork } from '../../work/hosts';
import { bundleAccounts } from './m10-bundle-accounts';
import { bundleHome } from './m10-bundle-home';
import {
  AGENT_COLUMNS,
  AGENT_TEXT,
  AgentColumns,
  type BundleParts,
  type BundlePartsDeps,
} from './m10-bundle-parts';
import { computerRules } from './m10-computer-settings';
import { repositoriesOfTrigger } from './m10-host-repositories';
import { nextRunId } from './m10-next-run';
import type { Kernel } from './types';

/**
 * Everything that an installed automation takes to its host (L24b §5.33.2, §5.33.4). Twice in a row
 * it is the same to the last byte, because its digest says whether the host has the newest one. So
 * nothing that moves by itself is in it: the policy brings the rules, the limits and what is left of
 * the budgets, and each run brings its own words.
 */

const NEXT = `select a.id as agent_id, coalesce(iif(a.id = t.agent_id, t.model_id, null), a.model_id)
    as model_id, a.effort, ${AGENT_COLUMNS}
   from automations t, agents a ${AGENT_TEXT}
  where t.id = ? and a.id = ? and a.state <> 'deleting'`;
/** The policy that a host holds is the newer one of the two, and it takes the place of these. */
const OF_THE_POLICY = {
  ...{ rules: [], egress: [], denylistExtra: [] },
  taint: { state: 'clean' as const, sources: [] },
};
const isForge = (source: string) => ['github', 'gitlab', 'bitbucket'].includes(source);

type Install = { installId: string; automationId: string; hostId: string };
type Files = Parameters<InstallsDeps['build']>[1];
type Keep = Files['keep'];
type Wants = Built['wants'];
type Spec = ReturnType<HostWork['spec']>;

export function installContents(
  k: Kernel,
  deps: Pick<BundlePartsDeps, 'connections' | 'secrets' | 'm3'> & {
    parts: BundleParts;
    knowledge: { copyOf(agentId: string, itemId: string): Uint8Array };
    /** Where a repository is. The projects start later than this. */
    repository: Parameters<typeof repositoriesOfTrigger>[1];
  },
  work: () => Pick<HostWork, 'spec' | 'watches'>,
) {
  const { conn } = k.db;
  const { parts, m3 } = deps;
  const logger = k.logger.child({ module: 'host-installs' });
  const next = conn.prepare(NEXT);
  const home = bundleHome(k.db);
  const accounts = bundleAccounts(k, {
    lending: deps.connections.carried.lending,
    redactor: deps.secrets.redactor,
  });
  const repositories = repositoriesOfTrigger(k, deps.repository);
  const hook = conn.prepare(
    `select token, scheme, secret_ref as secretRef from event_subscriptions
      where source = ? and account_id = ? and resource = ? and receiver = ?`,
  );

  async function template(
    { automationId, hostId }: Install,
    agentId: string,
    { workers, isExternal }: { workers: readonly string[]; isExternal: boolean },
    keep: Keep,
  ): Promise<RunTemplateV1> {
    const row = AgentColumns.optional().parse(next.get(automationId, agentId));
    if (!row) throw new KodaError('agent.not_found', { params: { id: agentId } });
    const runId = nextRunId(automationId, agentId);
    const place = {
      ...{ runId, sessionId: runId, hostId, agentId, automationId: null, repoId: null },
      // Nobody sees a run of its own begin, so it has no screen (L23 §5.5).
      ...{ browserProfile: row.browser_profile, screen: false, isNext: true },
    };
    const subject = { row, place, isExternal, worktreeId: null };
    const skills = await parts.skills(subject, keep);
    const memory = parts.memory(agentId);
    const { home: asks, shared } = await parts.rest(subject, keep);
    return {
      ...shared,
      ...{ skills, memory },
      guardrails: {
        ...OF_THE_POLICY,
        limits: m3.safety.limits.get(),
        permissions: parts.permissions(place),
      },
      computer: computerRules(k),
      home: home.grants({
        ...{ agentId, workers, tools: asks, carried: skills.map(({ id }) => id) },
        mcpTools: shared.tools.mcpTools,
      }),
      // The share of the day and of the month comes with the envelope (§5.33.7).
      budget: { ...parts.budget(row, runId), periodCapMicroUsd: null },
    };
  }

  /** The trigger may follow an account that its agent is not allowed to use (R82). */
  function triggerOf(
    { automationId, hostId }: Install,
    trigger: { source: string; accountId: string | null } | undefined,
  ): { trigger: InstallTriggerV1; accountId: string | null } {
    if (!trigger) return { trigger: { receivers: [] }, accountId: null };
    const { source } = trigger;
    const watches = work().watches(automationId);
    const accountId = trigger.accountId ?? watches[0]?.accountId;
    const stays = new KodaError('automation.not_installable', {
      params: { reason: 'integration_not_allowed_on_host' },
    });
    if (accountId === undefined) throw stays;
    // Events of these are read with the API credential, so nobody there needs the sign-in.
    const usesApi = API_SOURCES.has(source);
    const account = accounts.entry(source, accountId, usesApi ? 'home' : 'host', hostId);
    const api = usesApi ? accounts.api(source, accountId, hostId) : undefined;
    if (!account || !(usesApi ? api : accounts.travel(source, [accountId], hostId))) throw stays;
    const receivers = watches.flatMap((at): InstallTriggerV1['receivers'] => {
      const found = hook.get(at.source, at.accountId, at.resource, `host:${hostId}`) as
        { token: string; scheme: string; secretRef: string | null } | undefined;
      if (!found) return [];
      const { token, scheme, secretRef } = found;
      return [
        {
          ...{ source: at.source, accountId: at.accountId as never, resource: at.resource },
          ...{ token, scheme },
          ...(secretRef === null ? {} : { secretRef: secretRef as never }),
        },
      ];
    });
    return {
      trigger: {
        ...{ account, receivers },
        ...(api ? { api: { ...api, ref: api.ref as never } } : {}),
        ...(isForge(source) ? { repositories: repositories(watches) } : {}),
      },
      accountId,
    };
  }

  /** The file of each item in the version that it was made of, since every link asks for it. */
  const files = new Map<string, { version: string; blobId: string }>();

  async function passages(
    agentId: string,
    { atStart, items }: NonNullable<Spec['knowledge']>,
    { keep, again }: Files,
  ): Promise<NonNullable<Built['content']['spec']['knowledge']>> {
    const sent = [];
    for (const { itemId, name, version } of items) {
      const last = files.get(itemId);
      const isKept = last?.version === version && again(last.blobId);
      const blobId = isKept ? last.blobId : await keep(deps.knowledge.copyOf(agentId, itemId));
      files.set(itemId, { version, blobId });
      sent.push({ itemId, name, blobId: blobId as never });
    }
    return { atStart, items: sent };
  }

  return async (install: Install, given: Files): Promise<Built> => {
    const { keep } = given;
    const { intake: _, handoff: __, knowledge, ...spec } = work().spec(install.automationId);
    const { agentId } = spec;
    if (agentId === null) throw new KodaError('agent.not_found');
    const isExternal = spec.trigger.kind !== 'schedule' && spec.trigger.payloadIsRequest === true;
    // Words from outside give nobody work (L09 §5.6.1).
    const workers = isExternal ? [] : spec.delegateAgentIds.filter((id) => id !== agentId);
    const main = await template(install, agentId, { workers, isExternal }, keep);
    const delegateTemplates: Built['content']['delegateTemplates'] = [];
    for (const id of workers) {
      try {
        const made = await template(install, id, { workers: [], isExternal }, keep);
        delegateTemplates.push({ agentId: id, template: made });
      } catch (error) {
        // One that cannot work there is no reason to leave the automation here. It has no template,
        // so a call that names it is refused.
        if (!isKodaError(error)) throw error;
        logger.info('an agent cannot work for an install', {
          ...install,
          agentId: id,
          code: error.code,
        });
      }
    }
    const { trigger, accountId } = triggerOf(
      install,
      spec.trigger.kind === 'event'
        ? { source: spec.trigger.integrationId, accountId: spec.trigger.accountId ?? null }
        : undefined,
    );

    const wants = new Map<string, Wants[number]>();
    const want = (ref: string, kind: Wants[number]['kind']) => wants.set(ref, { ref, kind });
    for (const one of [main, ...delegateTemplates.map(({ template: made }) => made)])
      for (const { ref, kind } of one.credentialRefs) want(ref, kind as Wants[number]['kind']);
    for (const { ref } of [
      ...(trigger.account?.credentials ?? []),
      ...(trigger.api ? [trigger.api] : []),
    ])
      want(ref, 'integration');
    for (const { secretRef } of [...trigger.receivers, spec.webhook ?? {}])
      if (secretRef) want(secretRef, 'webhook-secret');

    return {
      content: {
        spec: {
          ...spec,
          ...(knowledge ? { knowledge: await passages(agentId, knowledge, given) } : {}),
          // There, another account of the same vendor could be the usual one, and what is open is
          // something else.
          ...(spec.trigger.kind === 'event' && accountId !== null
            ? {
                trigger: {
                  ...{ ...spec.trigger, accountId: accountId as never },
                  ...(trigger.repositories && spec.trigger.scope
                    ? {
                        scope: {
                          ...spec.trigger.scope,
                          ids: trigger.repositories.map(({ id }) => id),
                        },
                      }
                    : {}),
                },
              }
            : {}),
        },
        ...{ template: main, delegateTemplates, trigger },
      },
      wants: [...wants.values()],
    };
  };
}
