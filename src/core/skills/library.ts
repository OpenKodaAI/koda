import { agentPort } from './agent-port';
import { changes, purgeDue } from './changes';
import { createQueries } from './queries';
import type { SkillsDeps } from './ports';
import type { Context } from './records';

export function createLibrary(deps: SkillsDeps) {
  let onChange: ((id: string) => void) | undefined;
  const ctx: Context = {
    ...deps,
    changed(id) {
      clear();
      onChange?.(id);
    },
  };
  const { queries, tools, clear, enabled } = createQueries(ctx);
  return {
    ctx,
    agents: agentPort(ctx),
    service: { ...queries, ...changes(ctx) },
    ...tools,
    refresh: clear,
    purge: () => purgeDue(ctx),
    enabled,
    onChange(listener: (id: string) => void) {
      onChange = listener;
    },
  };
}
export type Library = ReturnType<typeof createLibrary>;
