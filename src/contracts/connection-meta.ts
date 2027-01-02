import type { IntegrationGrantView } from './entities/integrations';
import { defineAccessFor, defineTopics, type ProcedureMeta } from './procedure-meta';
import { entityTopic } from './topics';

const version = { since: '0.6', sensitive: false } as const;
const query = { ...version, kind: 'query' } as const;
const local = { ...version, kind: 'command', access: 'local-only' } as const;
const manage = { ...version, kind: 'command', access: 'remote-allowed', scope: 'manage' } as const;
const approval = { ...manage, access: 'remote-with-approval' } as const;
const privateChat = { ...manage, scope: 'chat', sensitive: true } as const;
const localStream = { ...version, kind: 'stream', access: 'local-only' } as const;
const inventory = { ...query, access: 'remote-allowed', scope: 'read' } as const;
const servers = { ...inventory, topics: () => ['mcp'] } as const;
const catalogue = { ...inventory, topics: () => ['integrations'] } as const;
const integration = defineTopics<{ id?: string; integrationId?: string }>(
  ({ id, integrationId }) => {
    const key = id ?? integrationId;
    return key && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(key)
      ? [entityTopic('integration', key)]
      : ['integrations'];
  },
);
const disableOnly = {
  ...manage,
  accessFor: defineAccessFor<{ enabled: boolean }>(({ enabled }) =>
    enabled ? 'local-only' : 'remote-allowed',
  ),
};
const membership = defineAccessFor<
  { agentIds: string[] },
  { agentIds: readonly string[] } | undefined
>(({ agentIds }, previous) =>
  previous && agentIds.every((id) => previous.agentIds.includes(id))
    ? 'remote-allowed'
    : 'local-only',
);
const level = { off: 0, read: 1, write: 2 };
const grant = defineAccessFor<
  Pick<IntegrationGrantView, 'access' | 'askFirst'> & { replyInPlace?: boolean },
  IntegrationGrantView | undefined
>((next, previous) => {
  if (!previous || level[next.access] > level[previous.access]) return 'local-only';
  if (previous.askFirst && !next.askFirst) return 'local-only';
  if (!previous.replyInPlace && next.replyInPlace) return 'local-only';
  return 'remote-allowed';
});
export const connectionMeta = {
  'mcp.listServers': servers,
  'mcp.getServer': servers,
  'mcp.listTools': servers,
  'mcp.listResources': { ...servers, scope: 'chat' },
  'mcp.listPrompts': { ...servers, scope: 'chat' },
  'mcp.searchRegistry': servers,
  'mcp.scanImports': { ...query, access: 'local-only', sensitive: true, topics: servers.topics },
  'mcp.listRuntimes': servers,
  'mcp.createServer': { ...local, sensitive: true },
  'mcp.updateServer': { ...local, sensitive: true },
  'mcp.removeServer': local,
  'mcp.consent': local,
  'mcp.previewTools': local,
  'mcp.setEnabled': disableOnly,
  'mcp.start': manage,
  'mcp.stop': manage,
  'mcp.restart': manage,
  'mcp.testDraft': { ...local, sensitive: true },
  'mcp.reviewTools': local,
  'mcp.setToolEnabled': disableOnly,
  'mcp.startAuth': { ...local, sensitive: true },
  'mcp.confirmAuthIssuer': local,
  'mcp.provideAuthClient': { ...local, sensitive: true },
  'mcp.cancelAuth': local,
  'mcp.readResource': privateChat,
  'mcp.getPrompt': privateChat,
  'mcp.applyImport': { ...local, sensitive: true },
  'mcp.respondElicitation': privateChat,
  'mcp.appAvailable': {
    ...inventory,
    scope: 'chat',
    sensitive: true,
    topics: () => [
      'mcp',
      'integrations',
      'agents',
      'conversations',
      'settings',
      'guardrails',
      'vault',
    ],
  },
  'mcp.appToolCall': privateChat,
  'mcp.installRuntime': local,
  'mcp.removeRuntime': local,
  'mcp.logs': { ...inventory, kind: 'stream' },
  'mcp.authFlow': { ...localStream, sensitive: true },
  'mcp.runtimeJob': localStream,
  'integrations.list': catalogue,
  'integrations.get': { ...inventory, topics: integration },
  'integrations.listActivity': { ...inventory, topics: integration },
  'integrations.connectMethods': { ...query, access: 'local-only', topics: integration },
  'integrations.takeCopied': { ...local, since: '0.12', sensitive: true },
  'integrations.startConnect': { ...local, sensitive: true },
  'integrations.cancelConnect': local,
  'integrations.nameAccount': local,
  'integrations.setDefaultAccount': approval,
  'integrations.setAccountAgents': { ...manage, accessFor: membership },
  'integrations.setAgentAccess': { ...manage, accessFor: grant },
  'integrations.setScopeEnabled': disableOnly,
  'integrations.disconnectAccount': approval,
  'integrations.disconnectAll': approval,
  'integrations.setAllowOnHosts': { ...local, sensitive: true },
  'integrations.setApiCredential': { ...local, sensitive: true },
  'integrations.authorizeHost': local,
  'integrations.revokeHostGrant': local,
  'integrations.confirmHostGrantRevoked': local,
  'integrations.checkAccount': manage,
  'integrations.act': { ...manage, since: '0.12', scope: 'chat' },
  'integrations.connectFlow': { ...localStream, sensitive: true },
} as const satisfies Record<string, ProcedureMeta>;
