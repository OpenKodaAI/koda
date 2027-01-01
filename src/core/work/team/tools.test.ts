import { describe, expect, it, vi } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import { MASCOT_HUES } from '@koda/contracts/entities/agent-parts';
import { WORK_TOOL_LIMITS, type ToolCtx } from '../../tools';
import { faceOf } from './mascot';
import { teamTools } from './tools';
import type { TeamRun } from './ports';

const call = {
  runId: 'run_1',
  stepId: 'stp_1',
  signal: new AbortController().signal,
} as unknown as ToolCtx;
const RUN: TeamRun = {
  rootRunId: 'run_1',
  agentId: 'agt_1',
  mode: 'auto-edit',
  attended: true,
  brain: { providerId: 'prv_1', modelId: 'prv_1:model', effort: 'medium' },
};
const one = { name: 'Lia', role: 'Writer', instructions: 'You write short launch texts.' };

function team(run: Partial<TeamRun> = {}, writes = 0) {
  const create = vi.fn((_form: CreationForm) => Promise.resolve('agt_2'));
  const tools = teamTools({
    runs: { facts: () => ({ ...RUN, ...run }), writes: () => writes },
    agents: { list: () => [], check: () => Promise.resolve(), create },
    channels: { of: () => [], create: () => 'cnv_1', invite: () => undefined },
  });
  return { tools, create };
}

describe('what stops an agent from adding to the team (L19 §3.5)', () => {
  it('L19 AC 35: the eleventh write of a request is refused', async () => {
    const last = team({}, WORK_TOOL_LIMITS.teamWritesPerRun - 1);
    await last.tools.agent_create.execute({ agents: [one] }, call);
    expect(last.create).toHaveBeenCalledOnce();
    const over = team({}, WORK_TOOL_LIMITS.teamWritesPerRun);
    await expect(over.tools.agent_create.execute({ agents: [one] }, call)).rejects.toMatchObject({
      code: 'guardrail.denied',
      messageRef: { params: { reason: 'team_limit' } },
    });
    expect(over.create).not.toHaveBeenCalled();
  });

  it('L19 AC 35: a run that nobody asked for is offered nothing and can do nothing', async () => {
    const { tools, create } = team({ attended: false });
    for (const tool of Object.values(tools))
      expect(tool.available?.({ runId: 'run_1' } as never)).toBe(false);
    await expect(tools.agent_create.execute({ agents: [one] }, call)).rejects.toMatchObject({
      messageRef: { params: { reason: 'not_attended' } },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses two agents of one name in one request', async () => {
    const { tools, create } = team();
    await expect(
      tools.agent_create.execute({ agents: [one, { ...one, name: 'LIA' }] }, call),
    ).rejects.toMatchObject({ code: 'agent.name_taken' });
    expect(create).not.toHaveBeenCalled();
  });
});

describe('the face of a new agent', () => {
  it('comes from the name, in a colour the team does not have', () => {
    expect(faceOf('Lia', new Set())).toEqual(faceOf('lia', new Set()));
    const [free] = MASCOT_HUES;
    expect(faceOf('Lia', new Set(MASCOT_HUES.filter((hue) => hue !== free))).hue).toBe(free);
    expect(MASCOT_HUES).toContain(faceOf('Lia', new Set(MASCOT_HUES)).hue);
  });
});
