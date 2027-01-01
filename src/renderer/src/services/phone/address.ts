/**
 * The code of a pairing in the address (L24 §5.4). `main.tsx` loads this file before the router,
 * which would take the fragment for a route. The token goes out of the address bar and the history.
 */
function takeCode(): string {
  if (!location.pathname.endsWith('/pair')) return '';
  const { hash } = location;
  history.replaceState(null, '', './');
  return hash;
}

export const pairingFragment = __KODA_TARGET__ === 'pwa' ? takeCode() : '';
