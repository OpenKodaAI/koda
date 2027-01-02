import { permissions } from './microsoft';
import type { Tokens } from './protocol';

/**
 * What the vendor granted, by the names that Koda asked with. Microsoft can answer with the full
 * address of a permission, and tells of the right to renew only by giving a refresh token.
 */
export function grantedScope(tokens: Tokens, requested: string) {
  if (tokens.scope === undefined) return requested;
  const granted = new Set(permissions(tokens.scope).split(' ').filter(Boolean));
  const names = new Set([...granted].map((scope) => scope.toLowerCase()));
  for (const scope of requested.split(' ').filter(Boolean))
    if (scope === 'offline_access' ? tokens.refresh_token : names.has(scope.toLowerCase()))
      granted.add(scope);
  return [...granted].join(' ');
}
/** The names that a token of an unreviewed server may give as its audience (L15 §5.8). */
export function audience(b: {
  integration: string | null;
  issuer: string;
  resource: string;
  indicator?: string | null | undefined;
  privateUrl?: string | null | undefined;
}) {
  if (b.integration) return undefined;
  const resources = [b.resource, b.indicator, b.privateUrl].flatMap((name) => name ?? []);
  return { issuer: b.issuer, resources };
}
