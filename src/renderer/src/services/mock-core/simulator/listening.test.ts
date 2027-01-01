import { describe, expect, it } from 'vitest';
import type { Agent } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { answerersOf } from './listening';

const agent = (id: string, name: string, role: string, state = 'idle') =>
  ({ id, name, role, state }) as unknown as Agent;
const team = [
  agent('agt_lead', 'Nova', 'Team lead'),
  agent('agt_design', 'Pixel', 'Design'),
  agent('agt_ci', 'Echo', 'CI watch'),
  agent('agt_gone', 'Zed', 'Research', 'archived'),
];
const channel = { agentIds: team.map((row) => row.id) } as unknown as Conversation;

describe('who answers a message to the group on the mock Core (L19 §5.1.1)', () => {
  it.each([
    ['Good morning everyone', ['agt_lead', 'agt_design', 'agt_ci']],
    ['Bom dia, pessoal', ['agt_lead', 'agt_design', 'agt_ci']],
    ['Is the contrast of this button fine?', ['agt_design']],
    ['Did the pipeline pass, and does the layout hold?', ['agt_design', 'agt_ci']],
    ['echo, what do you think?', ['agt_ci']],
    ['Zed, any news?', []],
    ['Let us move the launch by a week', []],
  ])('%s', (text, expected) => {
    expect(answerersOf(channel, team, text)).toEqual(expected);
  });
});
