import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import type { IntegrationAccessRows } from '../../integrations';
import { KodaError } from '../../kernel';
import type { McpSignInDeps } from './m5-sign-in';
import { signInRuns } from './m5-sign-in-runs';
import type { Kernel } from './types';

interface Call {
  runId: string;
  sessionId: string;
  agentId: string;
  accountId: string;
  integrationId: string;
}
const lifetime = 10 * 60_000;
const expired = () => new KodaError('integrations.account_expired');
const account = z.strictObject({
  external: z.string(),
  site: z.string().nullable(),
  region: z.string().nullable(),
  status: z.enum(['connected', 'expired']),
  native: z.literal([0, 1]),
  generation: z.string().nullable(),
});
export function createAccountWait(
  k: Kernel,
  deps: McpSignInDeps & { policy: IntegrationAccessRows },
) {
  const runs = signInRuns(k, deps);
  const pending = new Set<() => void>();
  let closed = false;
  const lookup = k.db.conn.prepare(`select a.external_id as external,a.base_url as site,a.region,
 a.status,r.runtime='native' as native,a.grant_id as generation from integration_accounts a
 join runs r on r.id=? and r.session_id=? and r.agent_id=?
 join sessions s on s.id=r.session_id and s.conversation_id=r.conversation_id and s.status='active'
 join conversations c on c.id=r.conversation_id and c.status='active' and c.deleted_at is null
 join agents g on g.id=r.agent_id and g.state='active'
 left join mcp_oauth_grants o on o.id=a.grant_id and o.integration_account_id=a.id
 where a.id=? and a.integration_id=? and r.host_id is null
 and r.status in ('running','waiting_input') and r.pause_requested=0
 and ((a.grant_id is null and a.auth_method!='oauth-mcp') or o.status='valid'
 or (o.status='expired' and a.status='expired'))
 and (a.status='expired' or a.expires_at is null or a.expires_at>?)`);
  function read({ runId, sessionId, agentId, accountId, integrationId }: Call) {
    if (!deps.policy.membership(integrationId, accountId)?.agentIds.includes(agentId)) return;
    return account.safeParse(
      lookup.get(runId, sessionId, agentId, accountId, integrationId, k.clock.now()),
    ).data;
  }
  function hold(call: Call, signal: AbortSignal) {
    const current = read(call);
    // To hold the run of a CLI means to stop it, and its other calls can go on.
    if (
      closed ||
      signal.aborted ||
      !deps.runner.driver.messageOf(call.runId) ||
      current?.status !== 'connected' ||
      current.native === 0
    )
      return;
    deps.engineRuns.transitions.apply(call.runId, 'condition', 'system', {
      holdReason: 'credentials',
    });
  }
  async function request(call: Call, signal: AbortSignal) {
    if (closed || signal.aborted) throw new KodaError('rpc.cancelled');
    const { runId, sessionId, agentId, accountId, integrationId } = call;
    const initial = read(call);
    const grant = deps.policy.grant(integrationId, agentId);
    if (initial?.status !== 'expired' || !grant || grant.access === 'off') throw expired();
    const { external, site, region } = initial;
    const req = { runId, sessionId, requestId: k.ids.ulid() };
    const href =
      '/integrations?' + new URLSearchParams({ integration: integrationId, account: accountId });
    const deadline = k.clock.now() + lifetime;
    runs.open(req, href, 'integrations.account_expired');
    return new Promise<void>((resolve, reject) => {
      let adopted = false;
      function valid() {
        if (
          closed ||
          signal.aborted ||
          k.clock.now() >= deadline ||
          runs.state(req) !== 'waiting_input'
        )
          return false;
        const current = read(call);
        if (!current || !isDeepStrictEqual(deps.policy.grant(integrationId, agentId), grant))
          return false;
        if (!adopted) return isDeepStrictEqual(current, initial);
        return (
          current.status === 'connected' &&
          current.external === external &&
          current.site === site &&
          current.region === region
        );
      }
      function settle(answer: boolean) {
        if (!pending.delete(cancel)) return;
        stop();
        off();
        unsubscribe();
        signal.removeEventListener('abort', cancel);
        try {
          if (!k.db.conn.open) return reject(expired());
          k.db.write((tx) => runs.finish(tx, req, answer ? 'answered' : 'expired'));
          if (answer) resolve();
          else reject(expired());
        } catch {
          reject(expired());
        }
      }
      function cancel() {
        k.db.whenIdle(() => settle(false));
      }
      function check() {
        k.db.whenIdle(() => {
          if (!pending.has(cancel)) return;
          if (!valid()) settle(false);
          else if (adopted) settle(true);
        });
      }
      // Adoption and feed notifications can arrive in either order in the same commit.
      const unsubscribe = k.domainBus.on('integration.account_reconnected', (event) => {
        if (
          event.accountId !== accountId ||
          event.integrationId !== integrationId ||
          event.actor !== 'local-desktop'
        )
          return;
        adopted = true;
        check();
      });
      const off = k.bus.on('feed.appended', check);
      const stop = k.clock.setTimer(lifetime, cancel);
      pending.add(cancel);
      signal.addEventListener('abort', cancel, { once: true });
      check();
    });
  }
  return {
    request,
    hold,
    close() {
      closed = true;
      for (const cancel of pending) cancel();
    },
  };
}
