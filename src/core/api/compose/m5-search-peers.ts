import { KodaError } from '../../kernel';
import { canonicalJson } from '../../tools';
import type { ConnectedSearchPort, SearchCandidate } from './connected-search';
import type { M3Area } from './m3';
import { operations, policyTool, type DefinitionDeps } from './m5-operations';
import type { dynamicTools } from './m5-dispatch';

type Scope = Parameters<ConnectedSearchPort['candidates']>[0];

export function searchPeers(
  m3: M3Area,
  d: DefinitionDeps,
  dispatch: ReturnType<typeof dynamicTools>['dispatch'],
): ConnectedSearchPort {
  function candidates(context: Scope) {
    const scope = d.scope(context);
    if (!scope || scope.deliveringAccountId === null) return [];
    const matches: SearchCandidate[] = [];
    for (const op of operations(d, scope)) {
      const { serverId, configHash, accountId } = op.target;
      if (!serverId || (op.raw !== 'web_search' && op.raw !== 'search_web')) continue;
      const def = m3.tools.registry.dynamic(op.name, context);
      if (!def || def.hash !== op.hash) continue;
      if (accountId) {
        const rule = d.policy.expose(policyTool(op, scope));
        if (!rule?.accountIds.includes(accountId)) continue;
      }
      matches.push({
        name: op.name,
        tool: op.raw,
        serverId,
        accountId,
        hash: def.hash,
        configHash,
        classes: def.effectiveClasses,
        inputSchema: op.schema,
        ...(def.integration ? { integration: def.integration } : {}),
      });
    }
    return matches;
  }
  return {
    candidates,
    async call(candidate, args, ctx) {
      const { agentId, sessionId, runId, stepId, signal } = ctx;
      const { name: toolName, hash, configHash, serverId, accountId } = candidate;
      const def = m3.tools.registry.dynamic(toolName, ctx);
      if (
        !def ||
        def.hash !== hash ||
        canonicalJson(candidate.classes) !== canonicalJson(def.effectiveClasses)
      )
        throw new KodaError('mcp.tool_changed');
      const result = await dispatch(
        def,
        { serverId, accountId, configHash },
        { agentId, sessionId, runId, stepId, toolName, args, providerCallId: null },
        signal,
        true,
      );
      if (result.isError) throw new KodaError('mcp.tool_error');
      return result.value;
    },
  };
}
