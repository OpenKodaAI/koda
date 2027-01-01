import type { MockContext } from '../handlers/types';

export const agentName = (ctx: MockContext, id: string | null) =>
  ctx.state.agents.find((agent) => agent.id === id)?.name ?? '';
