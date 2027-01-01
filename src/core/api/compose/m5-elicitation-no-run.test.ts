import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createMcpHandler,
  McpServer,
  inputRequired,
  inputResponse,
} from '@modelcontextprotocol/server';
import { expect, it, onTestFinished, vi } from 'vitest';
import * as z from 'zod';
import { toKodaError } from '@koda/contracts/errors';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL } from './m4-fixture';
import * as connections from './m5-connections';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const expired = { code: 'mcp.elicitation_expired' };
const scope = { kind: 'workspace' } as const;
type Desktop = Awaited<ReturnType<typeof desktop>>;

function audit(t: Desktop, serverId?: string) {
  const rows = t.db
    .prepare(
      'SELECT server_id, run_id, session_id, state, created_at, answered_at FROM mcp_elicitations',
    )
    .all();
  const now = t.clock.now();
  expect(rows).toEqual(
    serverId
      ? [
          {
            server_id: serverId,
            run_id: null,
            session_id: null,
            state: 'expired',
            created_at: now,
            answered_at: now,
          },
        ]
      : [],
  );
}

it.each(['previewTools', 'testDraft'] as const)(
  'L15 AC 40: %s cancels a question raised by tools/list without waiting for a run',
  async (method) => {
    const t = await desktop();
    const { mcp } = t.client;
    const draft = {
      name: 'booking',
      transport: 'stdio' as const,
      scope,
      launch: { kind: 'binary' as const, command: process.execPath },
      args: [await realpath('test/fixtures/mcp-launch/s8-elicitation.mjs'), 'list'],
      cwd: t.home,
    };
    const receipt = join(t.home, 'booking.trace');
    if (method === 'testDraft') {
      const { value } = await mcp.testDraft({ draft });
      if (!('needsConsent' in value)) throw new Error('Missing draft consent request');
      expect(t.db.prepare("SELECT id FROM processes WHERE owner='mcp'").all()).toEqual([]);
      const result = await mcp.testDraft({ draft, confirmedHash: value.configHash });
      expect(result.value).toMatchObject({ ok: false, error: expired });
      audit(t);
    } else {
      const {
        value: { id, configHash },
      } = await mcp.createServer(draft);
      await mcp.consent({ id, configHash });
      expect(await mcp.previewTools({ id }).catch(toKodaError)).toMatchObject(expired);
      audit(t, id);
    }
    await expect.poll(() => readFile(receipt, 'utf8'), POLL).toBe('cancel\n');
  },
);

function reader() {
  const actions: string[] = [];
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'reader', version: '1' });
      server.registerTool(
        'read',
        {
          inputSchema: z.strictObject({}),
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        },
        async (_, ctx) => {
          const result = inputResponse(ctx.mcpReq.inputResponses, 'confirmation');
          if (result.kind !== 'elicit')
            return inputRequired({
              inputRequests: {
                confirmation: inputRequired.elicit({
                  message: 'Confirm read',
                  requestedSchema: z.object({ confirm: z.boolean() }),
                }),
              },
            });
          actions.push(result.action);
          return { content: [{ type: 'text', text: 'Finished anyway' }] };
        },
      );
      return server;
    },
    { logger: {} },
  );
  onTestFinished(() => handler.close());
  return { actions, handler };
}

it('L15 AC 40: callInternal cancels an HTTP read question and discards the subsequent result', async () => {
  const url = 'https://example.test/mcp';
  const { actions, handler } = reader();
  const hook = vi.spyOn(connections, 'buildConnections');
  onTestFinished(() => hook.mockRestore());
  const t = await desktop();
  const { mcp } = t.client;
  const built = hook.mock.results[0];
  if (built?.type !== 'return') throw new Error('Missing MCP knowledge port');
  const wiring = built.value.knowledge;
  const transport = vi
    .spyOn(wiring.transport, 'send')
    .mockImplementation(async (request, policy) => {
      if (policy.kind !== 'mcp' || request.url !== url) throw new Error('Unexpected request');
      return handler.fetch(request);
    });
  onTestFinished(() => transport.mockRestore());
  const {
    value: { id, configHash },
  } = await mcp.createServer({ name: 'reader', transport: 'http', scope, url });
  await mcp.consent({ id, configHash });
  const {
    value: { toolsHash },
  } = await mcp.previewTools({ id });
  await mcp.setEnabled({ id, enabled: true, toolsHash });
  expect(actions).toEqual([]);
  await expect(
    wiring.mcp.callInternal({
      serverId: id,
      tool: 'read',
      args: {},
      purpose: 'knowledge',
    }),
  ).rejects.toMatchObject(expired);
  await expect.poll(() => actions, POLL).toEqual(['cancel']);
  audit(t, id);
});
