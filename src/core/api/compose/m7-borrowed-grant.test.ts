import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { expect, it, onTestFinished, vi } from 'vitest';
import * as z from 'zod';
import type { KodaClient } from '@koda/contracts/rpc';
import { makeCanary } from '../../../../test/canaries';
import type { OAuthTransport } from '../../provider-net';
import * as testing from '../testing';
import { turn } from './m4-fixture';
import { after, teamDesktop } from './m7-channels-fixture';

const desktop = teamDesktop(() => startFakeProviderServer([...defaultRoutes]));

const id = 'slack';
const operation = 'slack_read_channel';
const name = `${id}__${operation}`;
const agt = (value: string) => value as `agt_${string}`;

/** A Slack that answers one read tool. */
function peer(marker: string) {
  const reads: unknown[] = [];
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'offline-slack', version: '1' });
      server.registerTool(
        operation,
        {
          inputSchema: z.strictObject({ channel: z.string() }),
          annotations: { readOnlyHint: true },
        },
        async (args) => {
          reads.push(args);
          return { content: [{ type: 'text', text: 'Mooring moved to pier 4.' }] };
        },
      );
      return server;
    },
    { logger: {} },
  );
  onTestFinished(() => handler.close());
  const transport: OAuthTransport = {
    checkOAuth: vi.fn(),
    async send(request) {
      if (request.headers.get('authorization') !== 'Bearer ' + marker)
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
  return reads;
}

async function connect({ integrations, secrets }: KodaClient, marker: string) {
  const { value: form } = await secrets.createForm({
    purposeKey: 'integrations.connect',
    target: { kind: 'integration-connect', id },
    fields: [
      { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
    ],
  });
  await secrets.submitRequested({ requestId: form.requestId, value: marker });
  const { value } = await integrations.startConnect({
    id,
    method: 'token',
    mode: { kind: 'new' },
    input: { secretFormId: form.requestId },
  });
  for await (const frame of await integrations.connectFlow(value)) {
    if (frame.type !== 'items') continue;
    for (const event of frame.items) {
      if (event.state === 'needs-name')
        await integrations.nameAccount({ ...value, name: 'Team', handle: '@team' });
      if (event.state === 'completed') return;
      if (event.state === 'failed') throw new Error(event.error.code);
    }
  }
}

it('L19 AC 20, L09 AC 24: a worker asks before it reads Slack for a caller without a grant', async () => {
  const marker = makeCanary();
  const reads = peer(marker);
  const d = await desktop();
  const { client } = d.t;
  await connect(client, marker);
  const [ada, bob] = [await d.agent('Ada'), await d.agent('Bob')];
  const team = await d.channel([ada, bob]);
  await client.integrations.setAgentAccess({
    id,
    agentId: agt(bob),
    access: 'read',
    askFirst: false,
  });
  const read = (text: string) => ({
    when: { lastUserIncludes: text },
    ...turn([{ toolCall: { name, args: { channel: 'C1' } } }]),
  });

  // For the user himself Bob's own grant is enough.
  const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agt(bob)] });
  await d.t.load([read('Where is the mooring'), after(name, 'Pier 4.')]);
  await d.send(dm.id, 'Where is the mooring?');
  await d.settled();
  expect(reads).toHaveLength(1);
  expect((await client.approvals.list({ state: 'pending' })).items).toEqual([]);

  const delegate = (text: string) => ({
    when: { lastUserIncludes: text },
    ...turn([
      {
        toolCall: { name: 'delegate', args: { agent_id: bob, instruction: 'Read the pier news' } },
      },
    ]),
  });
  await d.t.load([
    delegate('Plan the arrival'),
    read('Read the pier news'),
    after(name, 'It is pier 4.'),
    after('delegate', 'We arrive at pier 4.'),
  ]);
  await d.send(team, 'Plan the arrival');
  await d.until(() => d.workers()[0]?.state === 'waiting');
  const { items } = await client.approvals.list({ state: 'pending' });
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ runId: d.workers()[0]?.run_id, toolName: name });
  expect(
    d.rows<{ reasons: string }>('select reason_codes as reasons from approvals')[0]?.reasons,
  ).toContain('grant_borrowed');
  expect(reads).toHaveLength(1);
  await client.approvals.answer({ approvalId: items[0]!.id, answer: 'allow-once' });
  await d.settled();
  expect(reads).toHaveLength(2);
  expect(d.workers()).toMatchObject([{ state: 'finished', summary: 'It is pier 4.' }]);

  // With a grant of her own Ada lends nothing that she does not have.
  await client.integrations.setAgentAccess({
    id,
    agentId: agt(ada),
    access: 'read',
    askFirst: false,
  });
  const other = await d.channel([ada, bob]);
  await d.t.load([
    delegate('Plan the departure'),
    read('Read the pier news'),
    after(name, 'Still pier 4.'),
    after('delegate', 'We leave from pier 4.'),
  ]);
  await d.send(other, 'Plan the departure');
  await d.settled();
  expect(reads).toHaveLength(3);
  expect(d.workers()[1]).toMatchObject({ state: 'finished' });
});
