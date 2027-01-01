import type { McpPeer, McpLauncher, McpToolService } from '../ports';
import { KodaError } from '../../kernel';
import { createMcpDialer, type DialerDeps } from '../protocol/dialer';
import { createSessionRoots } from '../protocol/roots';
import { createRequests, type RequestHooks } from '../protocol/requests';
import { createReviews, type AccountReview, type ReviewDeps } from './review';
import { createDiscovery, collectTools } from './discovery';
import { createDispatch, type DispatchDeps } from './dispatch';
import { createContent, type ContentDeps } from './content';
import { probeIdentity } from './identity';
import { createInventory } from './inventory';
import { readServer } from './records';

type FrameOperations = Pick<McpToolService, 'appAvailable' | 'appToolCall' | 'respondElicitation'>;
export interface McpToolsDeps
  extends
    ReviewDeps,
    RequestHooks,
    FrameOperations,
    Pick<ContentDeps, 'uploads' | 'ids' | 'check'>,
    Pick<DispatchDeps, 'redactor' | 'checkAccount' | 'withActivity'>,
    Pick<DialerDeps, 'version' | 'transport' | 'headers' | 'refresh' | 'checkChallenge'> {
  launcher(): Pick<McpLauncher, 'acquire' | 'getServer' | 'invalidate'>;
  invalidateFrames(id: string): void;
  includeTool(accountId: string, tool: string): boolean;
}
export function createMcpTools(deps: McpToolsDeps) {
  const request = createRequests(deps.clock, deps);
  const roots = createSessionRoots();
  const { remember, ...inventory } = createInventory(deps);
  const reviews = createReviews(deps, remember);
  const discovery = createDiscovery({
    clock: deps.clock,
    redactor: deps.redactor,
    launcher: deps.launcher,
    request: request.request,
    reviews: {
      enable: reviews.enable,
      observe(id, hash, tools, preview, current) {
        const account = readServer(deps.db, id).integration_account_id;
        const allowed = account
          ? tools.filter(
              (t) =>
                typeof t === 'object' &&
                t !== null &&
                'name' in t &&
                typeof t.name === 'string' &&
                deps.includeTool(account, t.name),
            )
          : tools;
        return reviews.observe(id, hash, allowed, preview, current);
      },
    },
  });
  const dialer = createMcpDialer({
    ...deps,
    roots: (_policy, client) => roots.list(client),
    stepUp: request.stepUp,
    elicit: request.elicit,
    changed: discovery.changed,
    closed(policy, client) {
      request.closed(client);
      discovery.closed(policy, client);
    },
  });
  const ctx = { ...deps, request: request.request, current: discovery.current, roots };
  const dispatch = createDispatch(ctx);
  const command = <T>(value: T) => ({ value, changeSeq: deps.feed.head() });
  const service: McpToolService = {
    ...createContent(ctx),
    appAvailable: deps.appAvailable,
    appToolCall: deps.appToolCall,
    respondElicitation: deps.respondElicitation,
    listTools: ({ serverId }) => reviews.list(serverId),
    async previewTools({ id }, caller) {
      const row = readServer(deps.db, id);
      if (row.enabled) throw new KodaError('mcp.hash_stale');
      if (row.integration_account_id) throw new KodaError('rpc.forbidden');
      return command(await discovery.preview(id, caller));
    },
    async setEnabled({ id, enabled, toolsHash }, caller) {
      if (readServer(deps.db, id).integration_account_id) throw new KodaError('rpc.forbidden');
      await discovery.enable(id, enabled, toolsHash, caller);
      const { config: _config, ...view } = await deps.launcher().getServer({ id }, caller);
      return command(view);
    },
    async reviewTools(input, caller) {
      return command(await reviews.review(input, caller.principal));
    },
    async setToolEnabled({ serverId, name, enabled }, caller) {
      return command(await reviews.switchTool(serverId, name, enabled, caller.principal));
    },
  };
  return {
    service,
    dialer,
    ...inventory,
    ...dispatch,

    async prepareAccountTools(
      peer: McpPeer,
      signal: AbortSignal,
      policy: AccountReview & { include(name: string): boolean; identityTool?: string | undefined },
    ) {
      const raw = await request.request(
        peer.client,
        (c, active) => collectTools(c, deps.redactor, active),
        { signal, timeout: 15000 },
      );
      const filtered = raw.filter((t) => policy.include(t.name));
      const ticket = reviews.prepareAccount(filtered, policy);
      const name = policy.identityTool;
      const identity =
        name && filtered.some((t) => t.name === name)
          ? await probeIdentity(request.request, peer, signal, name, deps.redactor)
          : undefined;
      return { ...ticket, identity };
    },
    listDraftTools: discovery.listDraftTools,

    onReady: discovery.onReady,
    onInvalidate(id: string) {
      discovery.onInvalidate(id);
      deps.invalidateFrames(id);
    },
    cancelClient: discovery.cancelClient,
    close: discovery.close,
  };
}
