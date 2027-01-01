import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { onTestFinished } from 'vitest';
import * as z from 'zod';
import { makeCanary } from '../../../../test/canaries';
import { KodaError } from '../../kernel';
import type { Vendor } from './m7-events-fixture';

/** A fake Linear: its GraphQL API and its MCP server over one list of issues and comments. */

interface Comment {
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  user: { id: string; name: string };
  issue: { id: string; title: string; team: { id: string } };
}

/** The API credential and the token of the MCP server are two secrets, as at Linear. */
export function linearVendor() {
  const state = {
    now: () => 0,
    mcpToken: makeCanary(),
    apiToken: makeCanary(),
    comments: [] as Comment[],
    issues: [] as object[],
    /** GraphQL requests, by the name of their operation. */
    asked: [] as string[],
    /** Runs inside the MCP call, after the comment exists and before the answer. */
    onComment: null as ((comment: Comment) => Promise<void>) | null,
    description: 'Adds a comment to an issue',
    destructive: false,
    /** The answer names the new comment. */
    named: true,
    /** The MCP server cannot be reached. */
    offline: false,
  };
  const list = <T extends { updatedAt: string }>(all: T[], filter: unknown) => {
    const since = (filter as { updatedAt?: { gte: string } } | undefined)?.updatedAt?.gte ?? '';
    return {
      nodes: all.filter(({ updatedAt }) => updatedAt >= since),
      pageInfo: { hasNextPage: false, endCursor: null },
    };
  };
  const comment = (body: string, issueId: string, user: Comment['user']): Comment => {
    const at = new Date(state.now()).toISOString();
    const made = {
      id: `c${state.comments.length + 1}`,
      body,
      createdAt: at,
      updatedAt: at,
      user,
      issue: { id: issueId, title: 'Tides', team: { id: 'T1' } },
    };
    state.comments.push(made);
    return made;
  };

  async function graphql(request: Request): Promise<Response> {
    if (request.headers.get('authorization') !== `Bearer ${state.apiToken}`)
      return new Response(null, { status: 401 });
    const { query, variables } = (await request.json()) as {
      query: string;
      variables: Record<string, unknown>;
    };
    state.asked.push(/query (\w+)/.exec(query)?.[1] ?? '');
    const data = query.includes('KodaViewer')
      ? { viewer: { id: 'koda-user', name: 'Koda' } }
      : query.includes('KodaChanges')
        ? {
            issues: list(state.issues as { updatedAt: string }[], variables['issues']),
            comments: list(state.comments, variables['comments']),
          }
        : { issue: state.issues.find((row) => (row as { id: string }).id === variables['id']) };
    return Response.json({ data }, { headers: { date: new Date(state.now()).toUTCString() } });
  }

  const mcp = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'linear', version: '1' });
      server.registerTool(
        'create_comment',
        {
          description: state.description,
          annotations: {
            readOnlyHint: false,
            destructiveHint: state.destructive,
            openWorldHint: true,
          },
          inputSchema: z.strictObject({ issueId: z.string(), body: z.string() }),
        },
        async ({ issueId, body }) => {
          const made = comment(body, issueId, { id: 'koda-user', name: 'Koda' });
          await state.onComment?.(made);
          const answer = state.named ? { id: made.id, body } : { ok: true };
          return { content: [{ type: 'text' as const, text: JSON.stringify(answer) }] };
        },
      );
      return server;
    },
    { logger: {} },
  );
  onTestFinished(() => mcp.close());

  const vendors: Record<string, Vendor> = {
    'api.linear.app': graphql,
    'mcp.linear.app': (request) => {
      if (state.offline) throw new KodaError('net.unreachable');
      return request.headers.get('authorization') === `Bearer ${state.mcpToken}`
        ? mcp.fetch(request)
        : new Response(null, { status: 401 });
    },
  };
  return { state, vendors, comment };
}
