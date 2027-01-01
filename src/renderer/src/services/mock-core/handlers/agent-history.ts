import { fail, optionalKey, result, str } from '../kernel';
import { paginate } from './lists';
import type { MockHandlers } from './types';

/** `agents.activity`, `agents.instructionVersions` and `agents.restoreInstructions` (L10 §2, §3). */
export const agentHistoryHandlers: MockHandlers = {
  'agents.activity': (input, ctx) =>
    paginate(ctx.state.agent(str(input, 'id')).recentActivity, input, 50, 100),
  'agents.instructionVersions': (input, ctx) =>
    ctx.state.versionsOf(ctx.state.agent(str(input, 'id'))).map((row) => ({ ...row })),
  'agents.restoreInstructions': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.restoreInstructions', () => {
      const agent = ctx.state.agent(str(input, 'id'));
      const source = ctx.state.versionsOf(agent).find((row) => row.version === input.version);
      if (!source) fail('agent.version_not_found');
      const version = ctx.state.writeVersion(agent, source.text, 'user');
      if (version === agent.instructionsVersion) return result(agent, ctx.kernel.head);
      const seq = ctx.state.putAgent({
        ...agent,
        instructions: source.text,
        instructionsVersion: version,
      });
      return result(ctx.state.agent(agent.id), seq);
    }),
};
