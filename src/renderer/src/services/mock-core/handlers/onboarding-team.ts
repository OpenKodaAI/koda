import type { Agent, StarterAgent } from '@koda/contracts/entities/agent';
import { fail, record, result, str } from '../kernel';
import { defaultChat } from '../providers-ops';
import { newAgent } from '../seed';
import { openDm } from './conversations';
import { uniqueName } from './names';
import type { MockContext, MockHandlers } from './types';

/**
 * `onboarding.starterTeam` and `onboarding.createTeam` (L10 §5.10). The six bundled starters, with
 * the English fallbacks the Core ships (`src/core/agents/seeds/starters.ts`); the renderer sends
 * translated names and roles back. Descriptions are the English seed text.
 */
const STARTERS: readonly (StarterAgent & { description: string })[] = [
  {
    id: 'lead',
    name: 'Team lead',
    role: 'Coordinator',
    mascot: { seed: 'starter-lead', shape: 'diamond', hue: 'tangerine', accessory: 'crown' },
    description: 'Plans the work, splits it into tasks and keeps the team on track.',
  },
  {
    id: 'builder',
    name: 'Builder',
    role: 'Engineer',
    mascot: { seed: 'starter-builder', shape: 'square', hue: 'moss', accessory: 'beanie' },
    description: 'Writes and changes code, with small, tested steps.',
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    role: 'Code review',
    mascot: { seed: 'starter-reviewer', shape: 'cloud', hue: 'iris', accessory: 'monocle' },
    description: 'Reviews changes for bugs, risks and clarity.',
  },
  {
    id: 'ci',
    name: 'CI watch',
    role: 'Pipelines',
    mascot: { seed: 'starter-ci', shape: 'bean', hue: 'coral', accessory: 'headphones' },
    description: 'Watches builds and pipelines and explains failures.',
  },
  {
    id: 'researcher',
    name: 'Researcher',
    role: 'Research',
    mascot: { seed: 'starter-researcher', shape: 'drop', hue: 'sky', accessory: 'glasses' },
    description: 'Finds and compares sources and sums up what they say.',
  },
  {
    id: 'analyst',
    name: 'Analyst',
    role: 'Data',
    mascot: { seed: 'starter-analyst', shape: 'circle', hue: 'honey', accessory: 'sunglasses' },
    description: 'Turns data into numbers, charts and plain conclusions.',
  },
];

interface Pick {
  id: string;
  name: string;
  role: string;
}

function picks(input: Record<string, unknown>): Pick[] {
  const list = Array.isArray(input.starters) ? input.starters.map(record) : [];
  if (list.length < 1 || list.length > STARTERS.length) fail('rpc.invalid_input', 'starters');
  const out = list.map((row) => ({
    id: str(row, 'id'),
    name: str(row, 'name'),
    role: str(row, 'role'),
  }));
  if (new Set(out.map((row) => row.id)).size !== out.length)
    fail('rpc.invalid_input', 'duplicate starter');
  return out;
}

function setArchived(ctx: MockContext, agent: Agent, archived: boolean): void {
  if (archived === (agent.state === 'archived')) return;
  ctx.state.putAgent({ ...agent, state: archived ? 'archived' : 'active' });
}

function setLead(ctx: MockContext, id: string | null): void {
  ctx.state.settings.set('workspace.leadAgentId', id);
  ctx.kernel.change('settings', 'workspace.leadAgentId');
}

/** The current lead, when it names a non-archived agent (L10 §5.11). */
function currentLead(ctx: MockContext): string | null {
  const id = ctx.state.setting('workspace.leadAgentId');
  if (typeof id !== 'string') return null;
  const agent = ctx.state.agents.find((row) => row.id === id);
  return agent && agent.state !== 'archived' ? id : null;
}

/**
 * One onboarding run per `idempotencyKey`: a repeat creates newly selected starters, keeps the
 * others, and archives (never deletes) the agents of this run whose starter was deselected.
 */
function createTeam(input: Record<string, unknown>, ctx: MockContext) {
  const run = str(input, 'idempotencyKey');
  const chosen = picks(input);
  const created = ctx.state.onboardingRuns.get(run) ?? new Map<string, string>();
  ctx.state.onboardingRuns.set(run, created);
  const selected = new Set(chosen.map((row) => row.id));
  for (const [starter, id] of created) {
    const agent = ctx.state.agents.find((row) => row.id === id);
    if (!agent) continue;
    if (!selected.has(starter) && ctx.state.setting('workspace.leadAgentId') === id)
      setLead(ctx, null);
    setArchived(ctx, agent, !selected.has(starter));
  }
  const hadLead = currentLead(ctx) !== null;
  // L10 §5.10, AC 21: the chosen model, else the default chat model of a connected provider.
  const model =
    typeof input.providerId === 'string' && typeof input.modelId === 'string'
      ? { providerId: input.providerId, modelId: input.modelId }
      : defaultChat(ctx.state.providers);
  for (const pick of chosen) {
    if (created.has(pick.id)) continue;
    const starter = STARTERS.find((row) => row.id === pick.id);
    if (!starter) fail('rpc.invalid_input', `starter ${pick.id}`);
    const taken = ctx.state.agents.map((row) => row.name);
    const id = ctx.kernel.newId('agt');
    ctx.state.putAgent(
      newAgent(id, ctx.kernel.iso(), {
        name: uniqueName(pick.name.trim().normalize('NFC'), taken),
        role: pick.role,
        description: starter.description,
        mascot: starter.mascot,
        ...(model
          ? {
              providerId: model.providerId as Agent['providerId'],
              modelId: model.modelId as Agent['modelId'],
            }
          : {}),
      }),
    );
    created.set(pick.id, id);
  }
  if (!hadLead) {
    const lead = selected.has('lead') ? created.get('lead') : undefined;
    const pick = lead ?? created.get(chosen[0]?.id ?? 'lead');
    if (pick) setLead(ctx, pick);
  }
  const agents = chosen.map((row) => ctx.state.agent(created.get(row.id) ?? ''));
  for (const agent of agents) openDm(ctx, agent);
  return result(
    agents.map((agent) => ctx.state.agent(agent.id)),
    ctx.kernel.head,
  );
}

export const onboardingTeamHandlers: MockHandlers = {
  'onboarding.starterTeam': () =>
    STARTERS.map(({ description: _description, ...starter }) => starter),
  'onboarding.createTeam': createTeam,
};
