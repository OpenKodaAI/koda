import * as z from 'zod';
import type { PolicyTool, RoutingDeps } from './ports';
import { eligible } from './eligible';
import { TOOL_CLASSES } from '@koda/contracts/entities/tool';
import { KodaError } from '../../kernel';
const schemaProperties = z.record(z.string(), z.unknown());
const selector = 'koda_account';
function label(deps: RoutingDeps, account: { id: string; name: string; handle: string }) {
  const raw = [account.name, account.handle]
    .map((field) => field.split(/[\r\n\u0085\p{Zl}\p{Zp}]/u, 1)[0])
    .join(' · ');
  const safe = Array.from(raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ''))
    .slice(0, 40)
    .join('');
  return account.id + ' ' + deps.untrusted(safe, 'integration.account');
}
export function choices(deps: RoutingDeps, tool: PolicyTool) {
  const properties = schemaProperties.safeParse(tool.schema.properties ?? {});
  if (!properties.success) return null;
  const collision = Object.hasOwn(properties.data, selector);
  if (collision) deps.logger.warn('integration.selector_collision', { integrationId: tool.id });
  const options = eligible(deps, tool, collision);
  if (!options.length) return null;
  return { options, collision, properties: properties.data };
}
export function exposeTool(deps: RoutingDeps, tool: PolicyTool) {
  const found = choices(deps, tool);
  if (!found) return null;
  const { options, properties } = found;
  const accountIds = options.map((o) => o.account.id);
  const classes = TOOL_CLASSES.filter((c) => options.some((o) => o.classes.includes(c)));
  const schema = structuredClone(tool.schema);
  if (accountIds.length > 1) {
    const description = options.map((o) => label(deps, o.account)).join(' · ');
    schema.properties = {
      ...properties,
      [selector]: { type: 'string', enum: accountIds, description },
    };
  }
  return { schema, accountIds, classes };
}
export function selectTool(
  deps: RoutingDeps,
  tool: PolicyTool,
  input: Readonly<Record<string, unknown>>,
) {
  const found = choices(deps, tool);
  if (!found) throw new KodaError('guardrail.denied');
  const args = { ...input };
  const select = !found.collision && Object.hasOwn(args, selector);
  const option = select
    ? found.options.find((o) => o.account.id === args[selector])
    : found.options[0];
  if (!option) throw new KodaError('guardrail.denied');
  if (select) delete args[selector];
  return {
    accountId: option.account.id,
    classes: option.classes,
    grant: option.grant,
    replyTool: option.replyTool,
    args,
    taints: true as const,
  };
}
