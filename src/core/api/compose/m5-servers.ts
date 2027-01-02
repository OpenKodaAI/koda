import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import {
  accountBinding,
  notionIdentity,
  type AccountContext,
  type IntegrationAccountDeps,
  type IntegrationCataloguePort,
  type createIntegrationPolicy,
  type Preview,
} from '../../integrations';
import type { LaunchManager, createMcpTools } from '../../mcp';
import { KodaError } from '../../kernel';

interface Deps {
  catalogue: IntegrationCataloguePort;
  policy: Pick<ReturnType<typeof createIntegrationPolicy>, 'classify' | 'scopeEnabled'>;
  launcher: Pick<LaunchManager, 'stageAccount' | 'stopAccount' | 'hasAccount'>;
  tools: Pick<ReturnType<typeof createMcpTools>, 'prepareAccountTools'>;
}
export function includeTool(entry: IntegrationEntry, name: string) {
  return entry.mcp?.toolPrefix?.some((prefix) => name.startsWith(prefix)) ?? true;
}
export function accountServers(d: Deps): IntegrationAccountDeps['mcp'] {
  async function stage(
    ctx: AccountContext,
    resource: string,
    signal: AbortSignal,
  ): Promise<Preview> {
    const { integrationId } = ctx;
    const entry = d.catalogue.get(integrationId);
    const binding = accountBinding(d, ctx, resource);
    const identityTool =
      integrationId === 'notion' && resource === 'https://mcp.notion.com/mcp'
        ? 'notion-get-self'
        : undefined;
    const candidate = await d.launcher.stageAccount(
      ctx.accountId,
      binding,
      (peer, active) =>
        d.tools.prepareAccountTools(peer, active, {
          integrationId,
          transport: binding.draft.transport,
          allowed: (name) => d.policy.classify(integrationId, name)?.enabled === true,
          include: (name) => includeTool(entry, name),
          identityTool,
        }),
      signal,
    );
    try {
      const review = candidate.value;
      const identity = review.identity === undefined ? undefined : notionIdentity(review.identity);
      return {
        identity,
        tools: review.tools,
        close: candidate.close,
        commit(tx, id) {
          const { serverId, created } = candidate.commit(tx, id);
          return review.commit(tx, serverId, created);
        },
      };
    } catch (error) {
      await candidate.close();
      throw error;
    }
  }
  return {
    async stage(ctx, resource, caller) {
      const signal = ctx.signal ?? caller.signal;
      if (!signal) throw new KodaError('rpc.cancelled');
      return stage(ctx, resource, signal);
    },
    async test(ctx, resource, signal) {
      const peer = await stage(ctx, resource, signal);
      try {
        return peer.identity;
      } finally {
        await peer.close();
      }
    },
    stop: (id) => d.launcher.stopAccount(id),
    ready: (id) => d.launcher.hasAccount(id),
  };
}
