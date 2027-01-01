/** The query parameter of a link into `/providers`, e.g. `?provider=prv_…`. */
export const PROVIDER_PARAM = 'provider';

/** `/providers` with the detail of one provider open. */
export function providerHref(providerId: string): string {
  return `/providers?${new URLSearchParams({ [PROVIDER_PARAM]: providerId }).toString()}`;
}
