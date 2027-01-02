import { AsyncIteratorClass } from '@orpc/contract';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { AuthOwner, McpAuthTarget } from '../ports';
import { KodaError, type CancelTimer } from '../../kernel';
import { clients } from './clients';
import { grants } from './grants';
import { Flow, local, missing, lifetime, sameOwner, required } from './flow';
import { device } from './device';
import { authorize } from './authorize';
import type {
  McpAuthorizationDeps,
  OAuthManager,
  OAuthMethod,
  DeviceMethod,
  McpSignInAttempt,
} from './ports';
export type * from './ports';
export { slackApi, slackUserToken, revokeSlackUserToken } from './slack';
export { carried, refused } from './failure';

type Stage = NonNullable<Awaited<ReturnType<typeof authorize>>> & {
  attempt?: McpSignInAttempt | undefined;
};
export function createMcpAuthorization(deps: McpAuthorizationDeps): OAuthManager {
  const registry = clients(deps);
  const access = grants(deps, registry);
  const { store } = access;
  const pending = new Map<string, Stage>();
  const flows = new Map<string, Flow>();
  const expiry = new Map<string, CancelTimer>();
  const running = new Map<string, Promise<void>>();
  let closed = false;
  function lookup(id: string, caller: ConnectionCaller) {
    local(caller);
    const flow = flows.get(id);
    if (!flow || flow.clientId !== caller.clientId) throw missing();
    return flow;
  }
  function staged(id: string, caller: ConnectionCaller) {
    lookup(id, caller);
    const item = pending.get(id);
    if (!item) throw missing();
    return item;
  }
  async function discard(id: string) {
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    item.attempt?.cancel();
    const ctl = new AbortController();
    const cancel = deps.clock.setTimer(5000, () => ctl.abort());
    try {
      await access.revokeTokens(item.grant, ctl.signal);
    } finally {
      cancel();
      deps.db.write((tx) => store.erase(tx, item.grant.id));
      await registry.release(item.client);
    }
  }
  async function cancel(id: string) {
    flows.get(id)?.finish({ state: 'cancelled' });
    await running.get(id);
    await discard(id);
  }
  async function cancelOwner(owner: AuthOwner) {
    await Promise.all(
      [...flows].filter(([, flow]) => sameOwner(owner, flow.owner)).map(([id]) => cancel(id)),
    );
  }
  function ok() {
    return { value: { ok: true as const }, changeSeq: deps.feed.head() };
  }
  async function begin(
    target: McpAuthTarget,
    caller: ConnectionCaller,
    method?: OAuthMethod,
    source: 'standalone' | 'sign-in' | { method: DeviceMethod; response: Response } = 'standalone',
  ) {
    local(caller);
    if (closed) throw required();
    const attempt = source === 'sign-in' ? deps.signIn?.(target, caller) : undefined;
    const replaced = cancelOwner(target.owner);
    const signal =
      attempt && caller.signal
        ? AbortSignal.any([attempt.signal, caller.signal])
        : (attempt?.signal ?? caller.signal);
    const flowId = deps.ids.ulid();
    const flow = new Flow(
      deps.clock,
      target.owner,
      { ...caller, signal },
      () => {
        if (closed) return;
        expiry.set(
          flowId,
          deps.clock.setTimer(lifetime, () => {
            flows.delete(flowId);
            expiry.delete(flowId);
            void discard(flowId).catch(() => deps.logger.warn('mcp.oauth.cleanup_failed'));
          }),
        );
      },
      attempt,
    );
    flows.set(flowId, flow);
    const work = replaced.then(() => {
      flow.signal.throwIfAborted();
      return typeof source === 'object'
        ? device(deps, registry, store, flow, target, source.method, source.response)
        : authorize(deps, registry, store, flow, target, method);
    });
    const job = work
      .then(async (result) => {
        if (result) {
          pending.set(flowId, { ...result, attempt });
          if (flow.terminal) await discard(flowId);
        }
        flow.finish({ state: 'completed' });
      })
      .catch((error: unknown) => flow.fail(error))
      .finally(() => running.delete(flowId));
    running.set(flowId, job);
    return { flowId };
  }
  async function revoke(owner: AuthOwner) {
    const cancelled = cancelOwner(owner);
    const removed = access.remove(owner);
    await cancelled;
    return removed;
  }
  return {
    authorize: (target, caller) =>
      begin(
        target,
        caller,
        target.entry?.auth.find((m) => m.type === 'oauth-mcp'),
      ),
    authorizeAccount: (target, method, caller) => begin(target, caller, method, 'sign-in'),
    stageDevice: (target, method, response, caller) =>
      begin(target, caller, undefined, { method, response }),
    async startAuth(input, caller) {
      local(caller);
      let target: McpAuthTarget;
      if ('serverId' in input) {
        const server = await deps.oauthServer(input.serverId);
        target = { resource: server.resource, owner: { serverId: input.serverId } };
      } else {
        if (!deps.accountDraft) throw new KodaError('rpc.invalid_input');
        target = await deps.accountDraft(input.accountDraft, caller);
      }
      const value = await begin(
        target,
        caller,
        target.entry?.auth.find((m) => m.type === 'oauth-mcp'),
        'serverId' in input ? 'sign-in' : 'standalone',
      );
      return { value, changeSeq: deps.feed.head() };
    },
    async confirmAuthIssuer({ flowId }, caller) {
      lookup(flowId, caller).answer();
      return ok();
    },
    async provideAuthClient(input, caller) {
      lookup(input.flowId, caller).answer(input);
      return ok();
    },
    async cancelAuth({ flowId }, caller) {
      lookup(flowId, caller);
      await cancel(flowId);
      return ok();
    },
    async authFlow({ flowId }, caller) {
      const ended = new AbortController();
      const signal = caller.signal ? AbortSignal.any([ended.signal, caller.signal]) : ended.signal;
      const iterator = lookup(flowId, caller).stream(signal);
      return new AsyncIteratorClass(
        () => iterator.next(),
        async () => {
          ended.abort();
          await iterator.return();
        },
      );
    },
    checkChallenge: access.checkChallenge,
    headers: (target, signal) => access.get(target, undefined, signal),
    refresh: (target, rejected, signal) => access.get(target, rejected, signal),
    pendingHeaders(id, resource, caller) {
      return store.headers(staged(id, caller).grant, resource);
    },
    async discard(id, caller) {
      lookup(id, caller);
      await discard(id);
    },
    async adopt(id, accountId, caller, commit) {
      const stage = staged(id, caller);
      const owner = { accountId };
      const current = store.find(owner);
      const { metadata: _, ...binding } = stage.grant;
      const grant = sameOwner(owner, binding.owner)
        ? stage.grant
        : await store.seal({ ...binding, owner });
      if (staged(id, caller) !== stage) throw missing();
      const result = store.publish(grant, current?.id, (tx, adopted) => {
        stage.attempt?.commit(tx, owner, grant.issuer);
        return commit(tx, adopted);
      });
      pending.delete(id);
      await registry.release(stage.client);
      if (current && current.client_id !== stage.client.id)
        await registry.cleanup(current.client_id, new AbortController().signal);
      return result;
    },
    revokeOnly: access.revokeOnly,
    detach: access.detach,
    revoke,
    async revokeAll() {
      for (const id of flows.keys()) await cancel(id);
      return access.all(revoke);
    },
    async cancelClient(clientId) {
      for (const [id, flow] of flows) if (flow.clientId === clientId) await cancel(id);
    },
    async close() {
      closed = true;
      for (const flow of flows.values()) flow.finish({ state: 'cancelled' });
      for (const timer of expiry.values()) timer();
      await Promise.allSettled([...running.values(), access.close()]);
      for (const id of pending.keys()) await discard(id);
      flows.clear();
      expiry.clear();
    },
  };
}
