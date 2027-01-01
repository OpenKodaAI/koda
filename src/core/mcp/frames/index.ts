import { createApps } from './apps';
import { createElicitations } from './elicitation';
import type { McpFrameDeps } from './ports';
export type { McpFrameDeps, AppInput } from './ports';

export function createMcpFrames(deps: McpFrameDeps) {
  const apps = createApps(deps);
  const prompts = createElicitations(deps);
  return {
    ...apps,
    ...prompts,
    invalidate(serverId: string) {
      apps.invalidate(serverId);
      prompts.invalidate(serverId);
    },
    close() {
      apps.close();
      prompts.close();
    },
  };
}
