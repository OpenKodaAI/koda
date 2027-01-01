import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { onTestFinished, vi } from 'vitest';
import * as z from 'zod';
import type { KodaClient } from '@koda/contracts/rpc';
import type { OAuthTransport } from '../../provider-net';
import * as testing from '../testing';

export const id = 'slack';
export const operation = 'slack_send_message';
const inputSchema = z.strictObject({
  channel: z.string(),
  text: z.string(),
  unfurl_links: z.boolean().optional(),
  unfurl_media: z.boolean().optional(),
});

/** A Slack server that takes one token. `refuse()` ends it, as the vendor does. */
export function peer(marker: string) {
  let refused = false;
  const received: z.infer<typeof inputSchema>[] = [];
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'offline-slack', version: '1' });
      server.registerTool(operation, { inputSchema }, async (args) => {
        received.push(args);
        return { content: [{ type: 'text', text: 'sent' }] };
      });
      return server;
    },
    { logger: {} },
  );
  onTestFinished(() => handler.close());
  const transport: OAuthTransport = {
    checkOAuth: vi.fn(),
    async send(request, policy) {
      if (policy.kind !== 'mcp' || request.url !== 'https://mcp.slack.com/mcp')
        throw new Error('Unexpected Slack request');
      if (refused || request.headers.get('authorization') !== 'Bearer ' + marker)
        return new Response(null, { status: 401 });
      return handler.fetch(request);
    },
  };
  const open = testing.openTestCore;
  const boot = vi
    .spyOn(testing, 'openTestCore')
    .mockImplementation((config, dir, overrides) =>
      open(config, dir, { ...overrides, connections: { transport } }),
    );
  onTestFinished(() => boot.mockRestore());
  return {
    received,
    refuse: () => {
      refused = true;
    },
  };
}

export async function connect({ integrations, secrets }: KodaClient, marker: string) {
  await integrations.setScopeEnabled({ id, scopeId: 'chat:write', enabled: true });
  const {
    value: { requestId },
  } = await secrets.createForm({
    purposeKey: 'integrations.connect',
    target: { kind: 'integration-connect', id },
    fields: [
      { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
    ],
  });
  await secrets.submitRequested({ requestId, value: marker });
  const { value } = await integrations.startConnect({
    id,
    method: 'token',
    mode: { kind: 'new' },
    input: { secretFormId: requestId },
  });
  for await (const frame of await integrations.connectFlow(value)) {
    if (frame.type !== 'items') continue;
    for (const event of frame.items) {
      if (event.state === 'needs-name')
        await integrations.nameAccount({ ...value, name: 'Team', handle: '@team' });
      if (event.state === 'completed') return event.accountId;
      if (event.state === 'failed') throw new Error(event.error.code);
    }
  }
  throw new Error('Missing Slack account');
}
