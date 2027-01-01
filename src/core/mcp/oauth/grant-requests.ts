import type { Binding, custody } from './custody';
import type { McpAuthorizationDeps } from './ports';
import { formRequest } from './protocol';
import { revokeSlackUserToken, slackApi, slackUserToken } from './slack';

export function grantRequests(
  { clock, net, logger }: Pick<McpAuthorizationDeps, 'clock' | 'net' | 'logger'>,
  store: Pick<ReturnType<typeof custody>, 'resolve'>,
) {
  function request(b: Binding, url: string, params: Record<string, string>, signal: AbortSignal) {
    const secret = b.secret ? store.resolve(b.secret, url) : undefined;
    const req = formRequest(url, { client_id: b.clientId, ...params }, secret, b.post);
    return net.send(new Request(req, { signal }), b.policy);
  }
  async function revokeTokens(b: Binding, signal: AbortSignal) {
    if (slackUserToken(b.integration, b.resource)) {
      try {
        const confirmed = await revokeSlackUserToken(
          net,
          store.resolve(b.access, slackApi),
          signal,
        );
        // auth.revoke confirms only the user token. A rotating grant still needs review.
        return confirmed && !b.refresh;
      } catch {
        return false;
      }
    }
    let ok = !!b.revoke || 'serverId' in b.owner;
    if (b.revoke) {
      for (const ref of [b.refresh, b.access]) {
        if (!ref) continue;
        try {
          const response = await request(
            b,
            b.revoke,
            {
              token: store.resolve(ref, b.revoke),
              token_type_hint: ref === b.refresh ? 'refresh_token' : 'access_token',
            },
            signal,
          );
          await response.body?.cancel();
          if (!response.ok) ok = false;
        } catch {
          ok = false;
        }
      }
    }
    return ok;
  }
  async function revokeSuccessor(next: Binding) {
    const ctl = new AbortController();
    const cancel = clock.setTimer(5000, () => ctl.abort());
    try {
      const confirmed = await revokeTokens(next, ctl.signal);
      if (!confirmed) logger.warn('mcp.oauth.revoke_failed');
      return confirmed;
    } finally {
      cancel();
    }
  }
  return { request, revokeTokens, revokeSuccessor };
}
