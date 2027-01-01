import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { onTestFinished } from 'vitest';
import * as z from 'zod';
import { makeCanary } from '../../../../test/canaries';
import type { Desktop } from './m4-fixture';
import { vendorDesktop } from './m7-events-fixture';

/** Slack with its MCP server, as the official one names its tools. */

const inputSchema = z.strictObject({
  channel: z.string(),
  text: z.string(),
  attachments: z.array(z.string()).optional(),
  unfurl_links: z.boolean().optional(),
  unfurl_media: z.boolean().optional(),
});
export type SlackPost = z.infer<typeof inputSchema>;

export async function slackDesktop(desktop: () => Promise<Desktop>) {
  const token = makeCanary();
  const sent: SlackPost[] = [];
  const reactions: unknown[] = [];
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'offline-slack', version: '1' });
      server.registerTool('slack_send_message', { inputSchema }, (args) => {
        sent.push(args);
        return { content: [{ type: 'text', text: 'sent' }] };
      });
      server.registerTool(
        'slack_add_reaction',
        { inputSchema: z.strictObject({ channel: z.string(), name: z.string() }) },
        (args) => {
          reactions.push(args);
          return { content: [{ type: 'text', text: 'added' }] };
        },
      );
      return server;
    },
    { logger: {} },
  );
  onTestFinished(() => handler.close());
  const { t } = await vendorDesktop(desktop, {
    'mcp.slack.com': (request) =>
      request.headers.get('authorization') === `Bearer ${token}`
        ? handler.fetch(request)
        : new Response(null, { status: 401 }),
  });
  const { integrations, secrets } = t.client;
  const id = 'slack';
  await integrations.setScopeEnabled({ id, scopeId: 'chat:write', enabled: true });
  await integrations.setScopeEnabled({ id, scopeId: 'reactions:write', enabled: true });
  const {
    value: { requestId },
  } = await secrets.createForm({
    purposeKey: 'integrations.connect',
    target: { kind: 'integration-connect', id },
    fields: [
      { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
    ],
  });
  await secrets.submitRequested({ requestId, value: token });
  const { value: flow } = await integrations.startConnect({
    id,
    method: 'token',
    mode: { kind: 'new' },
    input: { secretFormId: requestId },
  });
  let accountId = '';
  for await (const frame of await integrations.connectFlow(flow)) {
    if (frame.type !== 'items') continue;
    for (const event of frame.items) {
      if (event.state === 'needs-name')
        await integrations.nameAccount({ ...flow, name: 'Team', handle: '@team' });
      if (event.state === 'failed') throw new Error(event.error.code);
      if (event.state === 'completed') accountId = event.accountId;
    }
    if (accountId) break;
  }
  return {
    t,
    accountId,
    sent,
    reactions,
    /** An agent that may post in Slack without the question of its grant. */
    async writer(name: string) {
      const { agent } = await t.chat(name, 'auto-edit');
      await t.client.agents.update({
        id: agent.id,
        rev: agent.rev,
        patch: { permissions: { canSendMessages: true } },
      });
      await integrations.setAgentAccess({
        id,
        agentId: agent.id,
        access: 'write',
        askFirst: false,
      });
      return agent.id;
    },
  };
}
