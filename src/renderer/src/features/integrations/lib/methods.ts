import type { AccountView, CatalogueItem, ConnectMethod } from '@/services/integrations';

/** A way in, and whether it can be used here and now. */
export interface MethodChoice {
  option: ConnectMethod;
  enabled: boolean;
}

/** A sign-in that asks for nothing comes before one value to copy, and that before an own app. */
function effort({ last, fields }: ConnectMethod) {
  return last ? 2 : fields?.length ? 1 : 0;
}

/** The ways in that work, the easiest first. One that cannot be used takes no place in the list. */
export function usableMethods(methods: readonly MethodChoice[]): ConnectMethod[] {
  return methods
    .filter(({ enabled }) => enabled)
    .map(({ option }) => option)
    .sort((a, b) => effort(a) - effort(b));
}

/** How the account signed in before, else what the release checked, else the easiest. */
export function defaultMethod(usable: readonly ConnectMethod[], target?: AccountView) {
  return (
    usable.find(({ type }) => type === target?.method) ??
    usable.find(({ preferred }) => preferred) ??
    usable[0]
  );
}

/** Why the dialog has no way in, or not the one that the account had. */
export function closedReason(methods: readonly MethodChoice[], target?: AccountView) {
  const closed = methods.filter(({ enabled }) => !enabled).map(({ option }) => option);
  const option = target
    ? closed.find(({ type }) => type === target.method)
    : closed.length === methods.length
      ? closed[0]
      : undefined;
  if (!option) return;
  // One that the Core offers and this dialog cannot fill in has no reason of its own.
  return (!option.available && option.reason) || { key: 'integrations.core.unavailableMethod' };
}

/** The sites that a way in reaches. A service can run its MCP server in some of them only. */
export function regionsFor({ regions }: CatalogueItem, method: ConnectMethod) {
  return regions?.filter(({ mcp }) => method.type !== 'oauth-mcp' || mcp !== false) ?? [];
}

/**
 * Whether one press is enough (L16 §5.1.1): the page of the service asks for the consent, and the
 * dialog would ask for nothing. A CLI has no such page, so its sign-in waits for a yes here.
 */
export function startsAtOnce(
  integration: CatalogueItem,
  method: ConnectMethod,
  target?: AccountView,
) {
  return (
    (method.type === 'oauth-mcp' || method.type === 'oauth-pkce') &&
    !method.fields?.length &&
    (!!target?.region || regionsFor(integration, method).length < 2)
  );
}
