import type { ToolClass } from '@koda/contracts/entities/tool';
import { classifyTool, policies } from './classify';
import { connectedAccounts } from './eligible';
import { personRuns } from './person';
import { exposeTool, selectTool } from './selectors';
import type { PolicyTool, RoutingDeps } from './ports';

export function routing(deps: RoutingDeps) {
  function classify(id: string, toolName: string, classes?: readonly ToolClass[]) {
    return classifyTool(deps, id, toolName, classes);
  }
  function route(tool: PolicyTool, input: Readonly<Record<string, unknown>>, tainted: boolean) {
    const result = selectTool(deps, tool, input);
    if (tainted && result.classes.includes('send')) {
      const rules = policies(deps.catalogue.get(tool.id), tool.name);
      for (const { suppressPreview } of rules) {
        if (!suppressPreview) continue;
        for (const flag of [suppressPreview, ...(suppressPreview.also ?? [])]) {
          Object.defineProperty(result.args, flag.arg, {
            value: structuredClone(flag.value),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
    }
    return result;
  }
  function connected(id: string, agentId: string) {
    return connectedAccounts(deps, id, agentId).length > 0;
  }
  return {
    connected,
    classify,
    expose: (tool: PolicyTool) => exposeTool(deps, tool),
    route,
    personRuns: personRuns(deps),
  };
}
