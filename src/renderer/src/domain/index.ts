/**
 * The product vocabulary, as the UI sees it. The types live in `src/contracts` so the Core shares
 * them; this re-export is type-only, so nothing from the contract package enters the web bundle.
 */
export type * from '@koda/contracts';
