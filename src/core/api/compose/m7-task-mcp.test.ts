import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { expect, it, onTestFinished } from 'vitest';
import * as z from 'zod';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { MINUTE } from './m7-events-fixture';
import { acceptTools } from './m7-linear-fixture';
import { sourcesDesktop, type Issue } from './m7-task-sources-fixture';

const desktop = sourcesDesktop(() => startFakeProviderServer([...defaultRoutes]));
const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

/** The read tools of Linear's server over the issues that its API has as well. */
async function overMcp() {
  const x = await desktop({ credential: false });
  const calls: string[] = [];
  const shown = (issue: Issue) => ({
    id: issue.identifier,
    title: issue.title,
    description: issue.description,
    url: issue.url,
    priority: { value: issue.priority },
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    archivedAt: issue.archivedAt,
    status: issue.state.name,
    statusType: issue.state.type,
    labels: issue.labels.nodes.map(({ name }) => name),
    team: issue.team.name,
    teamId: issue.team.id,
  });
  const annotations = { readOnlyHint: true };
  const all = () => [...x.api.issues.values()];
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'linear', version: '2' });
      server.registerTool(
        'get_issue',
        { inputSchema: z.object({ id: z.string() }), annotations },
        ({ id }) => {
          calls.push('get_issue');
          const issue = all().find(({ identifier }) => identifier === id);
          return issue ? text(shown(issue)) : { ...text('Not found'), isError: true };
        },
      );
      server.registerTool('list_issues', { inputSchema: z.looseObject({}), annotations }, () => {
        calls.push('list_issues');
        return text({ issues: all().map(shown) });
      });
      server.registerTool(
        'list_comments',
        { inputSchema: z.object({ issueId: z.string() }), annotations },
        () => text({ comments: [] }),
      );
      return server;
    },
    { logger: {} },
  );
  onTestFinished(() => handler.close());
  x.linear.vendors['mcp.linear.app'] = (request) => handler.fetch(request);
  await x.connect(x.accountId);
  await acceptTools(x);
  return { ...x, calls };
}

it('L17 AC 47: without an API credential the issues come over MCP, and nothing can be sent', async () => {
  const x = await overMcp();
  const { client } = x.t;
  const issue = x.api.add(1);
  await expect(x.link()).rejects.toMatchObject({
    code: 'integrations.api_credential_required',
  });
  // This server has no tool for it.
  const account = { source: 'linear', accountId: x.accountId } as const;
  expect(await client.taskSources.scopes(account)).toEqual([]);
  const link = await x.link({ importMode: 'manual' });
  expect(link).toMatchObject({ transport: 'mcp', scopeName: 'Engineering' });
  await expect(x.twoWay(link.id)).rejects.toMatchObject({ code: 'tasks.transport_read_only' });
  const { value: task } = await client.tasks.importExternal({
    source: 'linear',
    accountId: x.accountId,
    ref: 'ENG-1',
    linkId: link.id,
  });
  expect(task).toMatchObject({ title: 'Tide table 1', external: { key: 'ENG-1' } });
  expect(x.d.origin(task.id)).toMatchObject({ origin_tainted: 1 });

  issue.title = 'Tide table, new';
  issue.updatedAt = new Date(x.t.clock.now() + MINUTE).toISOString();
  await x.pass(5 * MINUTE);
  expect((await x.d.get(task.id)).title).toBe('Tide table 1');
  await x.pass(12 * MINUTE);
  await x.until(async () => (await x.d.get(task.id)).title === 'Tide table, new');
  // The API was not asked, and no event poll runs for a link that has none.
  expect(x.api.state.asked).toEqual([]);
  expect(x.d.rows('select * from event_polls')).toEqual([]);

  // The same issue over the API is the same task, under the id that the API gives.
  await x.addCredential();
  await x.until(
    () => x.d.rows("select 1 from tasks where external_ref = 'linear:org:i1'").length === 1,
  );
  expect(await client.taskSources.list({})).toMatchObject([{ transport: 'api' }]);
  await x.twoWay(link.id);
  await x.d.move(task.id, 'done');
  await x.until(() => x.api.state.changes.length === 1);
  expect(x.d.rows('select id from tasks')).toHaveLength(1);
});
