import {
  AgentPermissionsSchema,
  type AgentPermissions,
} from '@koda/contracts/entities/agent-parts';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { ToolGroupSchema } from '@koda/contracts/entities/tool';
import type * as z from 'zod';
import { KodaError } from '../../kernel';
import type { CoveredSigning } from './covered';
import { addedDenyEntries } from './guardrails';
import type { M3Area } from './m3';
import { acksOn } from './m10-bundle-logins';
import { isHomeTool } from './m10-host-home';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/**
 * What a host may decide for a run (L09 §5.20). Every part of it is read through the check of its
 * signature, so what a change of the database file would widen does not get to a host.
 */

type Group = z.infer<typeof ToolGroupSchema>;
/**
 * The tools that a host carries out by itself. The ones that work on what the desktop keeps are
 * those of `m10-host-home`. The browser and the screen of a host come on top (L23 §5.11).
 */
const HOST_GROUPS: ReadonlySet<Group> = new Set([
  ...(['files', 'shell', 'git', 'web', 'meta', 'ui', 'artifacts'] as const),
]);
const HOST_TOOLS: ReadonlySet<string> = new Set(['load_skill', 'read_skill_file', 'skill_search']);
/** A host obtains no secret by asking (§5.10, R4902). */
const HELD_BACK: ReadonlySet<string> = new Set(['request_secret']);

const SOURCES = 64;
const LABEL = 200;

export interface PolicyRun {
  runId: string;
  sessionId: string;
  hostId: string;
  agentId: string;
  automationId: string | null;
  repoId: string | null;
  browserProfile: string;
  /** It does not exist yet, and nothing that is kept of runs is asked about it. */
  isNext?: boolean;
  /** The program for its screen is there (L23 §5.11). */
  screen: boolean;
}

/** What a person said about commands without a sandbox on that host, when they said something. */
export function unsandboxedOn(
  m3: Pick<M3Area, 'procs'>,
  hostId: string,
): Pick<RunBundleV1['guardrails'], 'unsandboxed'> {
  const { allowUnsandboxed: allowed, acknowledged } = m3.procs.targets.get(hostId);
  // Nobody can say no there who has not said yes before.
  return allowed || acknowledged ? { unsandboxed: { allowed, acknowledged } } : {};
}

export function bundlePolicy(
  k: Kernel,
  { m3, signing }: { m3: M3Area; signing: Pick<CoveredSigning, 'effective'> },
) {
  const { policy, runs } = m3.guardrails;
  const denied = addedDenyEntries(k);

  /** What the settings of this desktop allow, and what the host has a driver for (R4476). */
  function computerGroups(screen: boolean): Group[] {
    return [
      ...(settingOf(k, 'computer.browser.enabled') ? (['browser'] as const) : []),
      ...(screen ? (['computer'] as const) : []),
    ];
  }

  function permissions({ runId, hostId, agentId, browserProfile }: PolicyRun): AgentPermissions {
    const row = signing.effective('agents', agentId);
    const facts = runs.forRun(runId);
    if (!row || !facts) throw new KodaError('agent.not_found', { params: { id: agentId } });
    const { flags, agentMode: mode } = facts;
    return AgentPermissionsSchema.parse({
      ...{ mode, browserProfile, audience: row['perm_audience'] },
      ...{ canSendMessages: flags.send, canSpendMoney: flags.spend },
      ...{ canDeleteFiles: flags.delete, canPublish: flags.publish },
      externalMemory: row['external_memory'],
      externalKnowledge: row['external_knowledge'] === 1,
      externalRuntimeAcks: acksOn(hostId, row['external_runtime_acks']),
    });
  }

  /**
   * The tools of its agent that ask this desktop. An automation has a conversation of its own, so
   * it leads no channel and works for nobody in one. The host looks again when there is a run.
   */
  function ofNextRun({ runId, agentId }: PolicyRun) {
    const row = signing.effective('agents', agentId);
    const isExternal = runs.forRun(runId)?.instructionSource !== 'owner';
    const remembers = row?.['memory_enabled'] === 1;
    const sees = !isExternal || !['off', 'pinned'].includes(String(row?.['external_memory']));
    return (name: string): boolean => {
      if (name === 'remember' || name === 'forget_memory') return remembers;
      if (name === 'memory_search') return remembers && sees;
      if (name === 'knowledge_search') return !isExternal || row?.['external_knowledge'] === 1;
      return name === 'delegate' ? !isExternal : !name.startsWith('channel_');
    };
  }

  function taint(sessionId: string): RunBundleV1['guardrails']['taint'] {
    const sources = policy.taint.sources(sessionId).slice(-SOURCES);
    return {
      state: policy.taint.state(sessionId),
      sources: sources.map((source) => {
        const at = source.indexOf(':');
        const [kind, ref] = at < 1 ? [source, ''] : [source.slice(0, at), source.slice(at + 1)];
        return {
          kind: kind.slice(0, LABEL) || 'unknown',
          ...(ref ? { ref: ref.slice(0, LABEL) } : {}),
        };
      }),
    };
  }

  return {
    permissions,
    guardrails(run: PolicyRun): RunBundleV1['guardrails'] {
      const { agentId, automationId, hostId, repoId, sessionId } = run;
      return {
        rules: policy.rules.snapshot(agentId, automationId ?? undefined),
        limits: m3.safety.limits.get(),
        egress: policy.egress.snapshot(agentId, repoId),
        denylistExtra: denied(),
        ...unsandboxedOn(m3, hostId),
        permissions: permissions(run),
        taint: taint(sessionId),
      };
    },
    /** `home`: those that ask this desktop. */
    tools(run: PolicyRun): Pick<RunBundleV1['tools'], 'names' | 'classes'> & { home: string[] } {
      const { runId, sessionId, agentId } = run;
      const groups = new Set([...HOST_GROUPS, ...computerGroups(run.screen)]);
      const at = {
        runId,
        sessionId,
        agentId,
        tainted: policy.taint.state(sessionId) === 'tainted',
      };
      const next = run.isNext ? ofNextRun(run) : undefined;
      const asks = (name: string) => {
        const spec = m3.tools.registry.spec(name);
        if (spec === undefined || !isHomeTool(spec)) return false;
        return next ? next(name) : spec.available(at);
      };
      const offered = m3.tools.registry
        .list()
        .filter(
          ({ name, group, origin, enabled }) =>
            origin === 'native' &&
            enabled &&
            (groups.has(group) || HOST_TOOLS.has(name) || asks(name)) &&
            !HELD_BACK.has(name),
        );
      return {
        names: offered.map(({ name }) => name),
        home: offered.map(({ name }) => name).filter(asks),
        classes: offered.flatMap(({ name: tool, classes, effectiveClasses }) => {
          const added = effectiveClasses.filter((one) => !classes.includes(one));
          return added.length ? [{ tool, classes: added }] : [];
        }),
      };
    },
  };
}
