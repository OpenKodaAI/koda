import type { IntegrationAccountView } from '@koda/contracts/entities/integrations';
import type { InputOf } from '../../procedures';
import { metadata } from './catalogue';

export function endpoint(
  { id, method, input }: InputOf<'integrations.startConnect'>,
  previous?: IntegrationAccountView,
) {
  const meta = metadata(id);
  if (input?.region && previous && input.region !== previous.region)
    return 'integrations.account_mismatch';
  const region = input?.region ?? previous?.region;
  const selected = meta.regions?.find((r) => r.id === region);
  if (region && !selected) return 'rpc.invalid_input';
  const mcp = meta.kind === 'remote-mcp' && (!meta.native || method === 'oauth-mcp');
  if (selected && mcp && !selected.mcpUrl) return 'integrations.method_unavailable';
  if (meta.regions && !mcp && !selected) return 'rpc.invalid_input';
  if (id === 'shopify') {
    const slug = input?.account;
    if (slug && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) return 'rpc.invalid_input';
    const site = slug ? 'https://' + slug + '.myshopify.com' : previous?.site;
    if (!site) return 'rpc.invalid_input';
    if (previous && site !== previous.site) return 'integrations.account_mismatch';
    return { site };
  }
  return selected ? { site: selected.apiBase, region: selected.id } : {};
}
