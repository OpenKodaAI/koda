import { brandInfo } from '@koda/contracts/providers/brands';
import type { ModelProfile, ProfileSource } from '@koda/contracts/entities/model';
import { effectiveBaseUrl } from './connections';
import type { ProvidersContext } from './context';
import type { ListedModel } from './ports';
import { inferredProfile, localServerProfile } from './profiles';
import type { ConnectionRow } from './store';

export interface Planned {
  id: string;
  slug: string;
  catalogueKey: string | null;
  profileJson: string;
  source: ProfileSource;
  priceRuleId: string | null;
  profile: ModelProfile;
  found: boolean;
}

function searchSupported(
  row: ConnectionRow,
  profile: ModelProfile,
  source: ProfileSource,
  listing: ListedModel,
) {
  if (row.brand !== 'anthropic' || effectiveBaseUrl(row) !== brandInfo('anthropic').defaultBaseUrl)
    return false;
  if (
    !profile.tools ||
    profile.kind !== 'chat' ||
    profile.runtime !== 'native' ||
    listing.webSearch === false
  )
    return false;
  // A reported positive must not reverse a user opt-out.
  return profile.webSearch || (source === 'catalogue' && listing.webSearch === true);
}
export function plan(
  ctx: ProvidersContext,
  row: ConnectionRow,
  local: boolean,
  l: ListedModel,
): Planned {
  const match =
    row.catalogue_provider === null
      ? null
      : ctx.catalogue.lookup(row.catalogue_provider, l.slug, row.brand);
  const base = local ? localServerProfile(l) : (match?.profile ?? inferredProfile(l));
  const source: ProfileSource = local ? 'local-server' : (match?.source ?? 'inferred');
  const profile = { ...base, webSearch: !local && searchSupported(row, base, source, l) };
  const catalogueKey = match?.catalogueKey ?? null;
  const price = local || catalogueKey === null ? null : ctx.prices.current(catalogueKey);
  return {
    id: `${row.id}:${l.slug}`,
    slug: l.slug,
    catalogueKey,
    profileJson: JSON.stringify(profile),
    source,
    priceRuleId: price?.id ?? null,
    profile,
    found: match !== null,
  };
}
