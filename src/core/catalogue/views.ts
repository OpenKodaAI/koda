import type { ModelProfile, ProfileSource } from '@koda/contracts/entities/model';
import type { Id } from '@koda/contracts/ids';
import type { PriceRule } from '@koda/contracts/entities/price';
import { MODEL_CAPABILITIES, type ModelView } from '@koda/contracts/entities/provider';

/**
 * The `Model` view of L04 §9 (with §9.1 item 3), shared by `providers.catalogue` here and
 * `providers.models` (package B): prices are the current rule's base tier in USD per MTok, `0` for
 * local models and `null` when unknown ("Price unknown").
 */

type Capability = (typeof MODEL_CAPABILITIES)[number];

export interface ModelViewInput {
  id: string;
  providerId: Id<'prv'>;
  profile: ModelProfile;
  profileSource: ProfileSource;
  price: PriceRule | null;
  local: boolean;
  enabled: boolean;
  available: boolean;
}

const usd = (micro: number) => micro / 1_000_000;

export function capabilitiesOf(profile: ModelProfile): Capability[] {
  const flags: Record<Capability, boolean> = {
    vision: profile.input.includes('image'),
    tools: profile.tools,
    reasoning: profile.efforts.length > 0,
    audio: profile.input.includes('audio') || profile.output.includes('audio'),
    code: profile.code,
    fast: profile.tier === 'fast',
  };
  return MODEL_CAPABILITIES.filter((capability) => flags[capability]);
}

export function modelView(input: ModelViewInput): ModelView {
  const { profile, price, local } = input;
  const view: ModelView = {
    id: input.id,
    providerId: input.providerId,
    name: profile.name,
    slug: profile.slug,
    contextWindow: profile.contextWindow,
    runtime: profile.runtime,
    inputPricePerMTok: local ? 0 : price ? usd(price.base.input) : null,
    outputPricePerMTok: local ? 0 : price ? usd(price.base.output) : null,
    capabilities: capabilitiesOf(profile),
    enabled: input.enabled,
    tier: profile.tier,
    efforts: [...profile.efforts],
    available: input.available,
    profileSource: input.profileSource,
    kind: profile.kind,
    deprecated: profile.deprecated,
  };
  if (profile.description !== undefined) view.description = profile.description;
  return view;
}
