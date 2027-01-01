import type { Agent } from '@koda/contracts/entities/agent';
import { KodaError } from '@koda/contracts/errors';
import { fail, optionalKey, record, result, str } from '../kernel';
import { removeKnowledge } from '../context/library';
import { clearAgentMemory } from '../context/memory';
import { commitAgent, forgetMemberships } from '../connections/accounts';
import { MOCK_SETTINGS_ENV } from '../settings-defaults';
import { agentPage } from './lists';
import type { MockContext, MockHandlers } from './types';

const SCALARS = [
  'name',
  'role',
  'description',
  'mascot',
  'providerId',
  'modelId',
  'credentialId',
  'effort',
  'fallbackModelId',
  'fallbackAllowCrossing',
  'temperature',
  'maxOutputTokens',
  'autoCompact',
  'memoryEnabled',
  'knowledgeAutoInject',
  'disabledSkills',
] as const;

export function checkName(ctx: MockContext, id: string, name: unknown): void {
  if (typeof name !== 'string' || name.trim().length < 1 || name.length > 32)
    fail('agent.invalid', 'name');
  const taken = ctx.state.agents.some(
    (agent) =>
      agent.id !== id &&
      agent.state !== 'archived' &&
      agent.name.toLowerCase() === name.trim().toLowerCase(),
  );
  if (taken) fail('agent.name_taken', name);
}

/**
 * A folder outside the workspace folder has to be trusted first (L10 §5.5). The mock has no disk, so
 * the question about it names no files.
 */
function checkFolders(ctx: MockContext, storage: Record<string, unknown>): void {
  const workspace = `${String(MOCK_SETTINGS_ENV.homeDir)}/Koda`;
  const extra = Array.isArray(storage.extraDirs) ? storage.extraDirs.map(record) : [];
  const asked: [string, unknown][] = [
    ['outputDir', storage.outputDir],
    ...extra.map(({ path }): [string, unknown] => ['extraDirs', path]),
  ];
  for (const [field, value] of asked) {
    if (typeof value !== 'string') continue;
    const path = value.trim().replace(/^~(?=\/)/, String(MOCK_SETTINGS_ENV.homeDir));
    const within = (root: string) => path === root || path.startsWith(`${root}/`);
    if (within(workspace) || [...ctx.state.trustedFolders.keys()].some(within)) continue;
    throw new KodaError('folder.untrusted', { params: { field, path, files: '' } });
  }
}

/** Applies an `agents.update` patch (L10 §3.2): scalars replace, nested groups merge. */
function applyPatch(ctx: MockContext, agent: Agent, patch: Record<string, unknown>): Agent {
  if (patch.name !== undefined) checkName(ctx, agent.id, patch.name);
  const next: Agent = structuredClone(agent);
  const target = next as unknown as Record<string, unknown>;
  for (const key of SCALARS)
    if (patch[key] !== undefined) target[key] = structuredClone(patch[key]);
  if (patch.disabledSkills !== undefined)
    ctx.state.skills.setDisabled(agent.id, next.disabledSkills);
  if (typeof patch.instructions === 'string' && patch.instructions !== agent.instructions) {
    next.instructions = patch.instructions.trim();
    next.instructionsVersion = ctx.state.writeVersion(agent, next.instructions, 'user');
  }
  if (patch.permissions !== undefined)
    next.permissions = { ...next.permissions, ...record(patch.permissions) };
  if (Array.isArray(patch.externalRuntimeAcks)) {
    next.permissions.externalRuntimeAcks =
      patch.externalRuntimeAcks as Agent['permissions']['externalRuntimeAcks'];
  }
  if (patch.storage !== undefined) checkFolders(ctx, record(patch.storage));
  if (patch.storage !== undefined) next.storage = { ...next.storage, ...record(patch.storage) };
  if (patch.limits !== undefined) next.limits = { ...next.limits, ...record(patch.limits) };
  return next;
}

type AgentState = Agent['state'];

/**
 * L10 §5.11 for archive and delete: refused with `agent.is_lead` while the agent is the lead and
 * another non-archived agent exists; the last one clears the setting.
 */
function releaseLead(ctx: MockContext, agent: Agent): void {
  if (ctx.state.setting('workspace.leadAgentId') !== agent.id) return;
  const others = ctx.state.agents.filter((row) => row.id !== agent.id && row.state !== 'archived');
  if (others.length > 0) fail('agent.is_lead');
  ctx.state.settings.set('workspace.leadAgentId', null);
  ctx.kernel.change('settings', 'workspace.leadAgentId');
}

/** One state-machine edge of L10 §4.1. */
function transition(path: string, from: readonly AgentState[], to: AgentState) {
  return (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const agent = ctx.state.agent(str(input, 'id'));
      if (!from.includes(agent.state)) fail('agent.invalid_transition', `${agent.state} → ${to}`);
      if (to === 'archived') {
        // L10 §4.1: an agent with open runs is archived only with `cancelRuns`.
        if (input.cancelRuns !== true && ctx.sim.runs.driven(agent.id)) fail('agent.busy');
        releaseLead(ctx, agent);
        ctx.sim.runs.stopAgent(agent.id);
      }
      const seq = ctx.state.putAgent({ ...agent, state: to });
      return result(ctx.state.agent(agent.id), seq);
    });
}

export const agentHandlers: MockHandlers = {
  'agents.list': (input, ctx) => agentPage(ctx, input),
  'agents.get': (input, ctx) => ctx.state.agent(str(input, 'id')),
  'agents.update': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.update', () => {
      const agent = ctx.state.agent(str(input, 'id'));
      if (input.rev !== agent.rev) fail('db.conflict', `rev ${String(input.rev)} ≠ ${agent.rev}`);
      const patch = record(input.patch);
      const next = applyPatch(ctx, agent, patch);
      const seq = Array.isArray(patch.tools)
        ? commitAgent(ctx, next, patch.tools as Agent['tools'])
        : ctx.state.putAgent(next);
      return result(ctx.state.agent(agent.id), seq);
    }),
  'agents.pause': transition('agents.pause', ['active'], 'paused'),
  'agents.resume': transition('agents.resume', ['paused'], 'active'),
  'agents.archive': transition('agents.archive', ['active', 'paused'], 'archived'),
  'agents.unarchive': transition('agents.unarchive', ['archived'], 'active'),
  'agents.delete': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.delete', () => {
      const agent = ctx.state.agent(str(input, 'id'));
      // L10 §5.4: compared after trim, case-sensitive, like the Core.
      if (str(input, 'confirmName').trim() !== agent.name) fail('agent.confirm_mismatch');
      releaseLead(ctx, agent);
      forgetMemberships(ctx, agent.id);
      clearAgentMemory(ctx.state, agent.id);
      removeKnowledge(ctx.state, ctx.state.knowledge.owned(agent.id));
      ctx.state.agents = ctx.state.agents.filter((candidate) => candidate.id !== agent.id);
      return result({ ok: true }, ctx.kernel.change('agents', agent.id, 'delete'));
    }),
  'agents.reorder': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.reorder', () => {
      // L10 §3.2: `ids` is exactly the non-archived agents, in the new order.
      const ids = Array.isArray(input.ids) ? input.ids.map(String) : [];
      const live = ctx.state.agents.filter((agent) => agent.state !== 'archived');
      const known = new Set<string>(live.map((agent) => agent.id));
      if (
        new Set(ids).size !== ids.length ||
        ids.length !== live.length ||
        ids.some((id) => !known.has(id))
      )
        fail('agent.invalid', 'order');
      const listed = ids.map((id) => ctx.state.agent(id));
      const rest = ctx.state.agents.filter((agent) => !known.has(agent.id));
      ctx.state.agents = [...listed, ...rest];
      return result({ ok: true }, ctx.kernel.change('agents', null, 'invalidate'));
    }),
};
