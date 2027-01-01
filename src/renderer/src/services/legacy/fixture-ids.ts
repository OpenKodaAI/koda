import {
  fixtureEntityId,
  fixtureModelId,
  fixtureSlug,
  type FixturePrefix,
} from '../mock-core/fixture-aliases';
import { KODA_TARGET } from '../target';

/**
 * The fixture slug the legacy screens use for a mock Core id (web), else the id itself. `target.ts` says
 * why each function here has two conditions.
 */
export function legacyEntityId(id: string): string {
  return __KODA_TARGET__ === 'web' && KODA_TARGET === 'web' ? fixtureSlug(id) : id;
}

/** `/chat/cnv_…` → `/chat/<slug>` on the web target (see `legacyEntityId`). */
export function legacyRoute(href: string): string {
  return __KODA_TARGET__ === 'web' && KODA_TARGET === 'web'
    ? href.replace(/\b(agt|cnv|rep|wtr)_[0-9A-HJKMNP-TV-Z]{26}\b/g, (id) => fixtureSlug(id))
    : href;
}

/** The mock Core id of a fixture slug (web), else the id itself: the inverse of `legacyEntityId`. */
export function coreEntityId(prefix: FixturePrefix, id: string): string {
  return __KODA_TARGET__ === 'web' && KODA_TARGET === 'web' && !id.startsWith(`${prefix}_`)
    ? fixtureEntityId(prefix, id)
    : id;
}

/** The fixture slug of a mock Core model id (`prv_…:claude-opus-5-5`, web), else the id itself. */
export function legacyModelId(id: string): string {
  return legacyEntityId(id);
}

/** The mock Core model id of a fixture model slug (web), else the id itself. */
export function coreModelId(id: string): string {
  return __KODA_TARGET__ === 'web' && KODA_TARGET === 'web' && !id.startsWith('prv_')
    ? fixtureModelId(id)
    : id;
}
