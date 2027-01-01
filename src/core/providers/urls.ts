import type { ProvidersContext } from './context';
import type { CheckedUrl } from './ports';

/**
 * L04 §7's URL policy for user base URLs, as the commands apply it before a URL is stored. There
 * is one policy, provider-net's (`checkBaseUrl` through the net port), which also re-checks every
 * resolved address and pins the socket at send time: a URL is stored only if provider-net would
 * call it.
 */

/** Parses and checks a user base URL; fails `provider.invalid_url`. */
export function checkBaseUrl(ctx: ProvidersContext, raw: string): CheckedUrl {
  return ctx.net.checkBaseUrl(raw, { hasKey: false });
}

/** A key may be sent to `baseUrl` (L04 §7): refuses `http` to a non-local host (`insecure_url`). */
export function assertKeyAllowed(ctx: ProvidersContext, baseUrl: string): void {
  ctx.net.checkBaseUrl(baseUrl, { hasKey: true });
}

/** True for a loopback base URL; `false` for anything else, an unparsable one included. */
export function isLoopbackUrl(ctx: ProvidersContext, raw: string): boolean {
  try {
    return checkBaseUrl(ctx, raw).loopback;
  } catch {
    return false;
  }
}
