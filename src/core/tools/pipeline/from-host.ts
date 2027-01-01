import type { DynamicToolSource, ToolCallRequest } from '../ports';
import type { Registry } from '../registry/registry';
import type { SecretRedactor } from '../../secrets';
import { dynamicContext } from '../registry/availability';
import { KodaError } from '../../kernel';
import { prepareDynamic } from './dynamic';
import { argsColumns, decisionInput, secretRefPaths } from './prepare';

/**
 * A call of an MCP or integration tool that a run on a host asks for (L24b §5.20). The desktop has
 * no step of its own for it, so it is checked and bound as a call of the pipeline is, and recorded
 * by the home services.
 */
export async function prepareHostCall(
  deps: { registry: Registry; dynamic: DynamicToolSource; redactor: SecretRedactor },
  call: ToolCallRequest,
) {
  const live = deps.registry.dynamic(call.toolName, dynamicContext(call));
  if (!live) throw new KodaError('tool.unavailable');
  const columns = argsColumns(deps.redactor, call.args);
  const prepared = await prepareDynamic(deps, call, live, columns, secretRefPaths(call.args));
  if (prepared.kind === 'rejected') throw new KodaError(prepared.errorCode);
  const binding = prepared.dynamic?.binding;
  // No account of this agent fits the call.
  if (!binding) throw new KodaError('guardrail.denied');
  const { serverId, accountId } = deps.dynamic.target(live, call);
  return {
    ...{ binding, timeoutMs: prepared.timeoutMs, classes: prepared.classes },
    question: decisionInput(call, prepared),
    owners: [serverId, accountId].filter((id) => id !== null),
    execute: (ctx: Parameters<typeof prepared.spec.execute>[1]) =>
      prepared.spec.execute(prepared.input, ctx),
  };
}
