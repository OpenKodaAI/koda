import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { KodaError, realClock } from '../../../src/core/kernel';
import type { OAuthTransport } from '../../../src/core/provider-net';
import { assertCanaryFreeSync } from '../../canaries';
import { authority, createConnectionTransport, listen, reply } from './index';

const issuer = 'https://mcp.notion.com';
export const resource = issuer + '/mcp';
export const page = { id: 'postal', title: 'Postal atlas' };
export const identity = {
  workspace: { id: 'a'.repeat(32), name: 'Archive' },
  user: { id: 'b'.repeat(32), name: 'Reader' },
};
const markers = ['synthetic-access-', 'synthetic-refresh-', 'synthetic-management', 'test-code'];
export function checked<T>(value: T, roots: string[] = []): T {
  assertCanaryFreeSync({ markers, payloads: [value], roots });
  return value;
}
function result(value: object) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}
function pages(fetchAvailable: boolean) {
  const data = {
    searches: 0,
    fetches: [] as string[],
    probes: 0,
    body: 'Atlas of the western coast',
    reject: false,
    truncated: false,
    pause: undefined as Promise<void> | undefined,
  };
  const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'offline-notion', version: '1' });
      server.registerTool(
        'notion-get-self',
        { annotations, inputSchema: z.strictObject({}) },
        async () => {
          data.probes++;
          return result(identity);
        },
      );
      server.registerTool(
        'notion-search',
        { annotations, inputSchema: z.strictObject({ query: z.string() }) },
        async () => {
          data.searches++;
          return result({ results: [page] });
        },
      );
      if (!fetchAvailable) return server;
      server.registerTool(
        'notion-fetch',
        { annotations, inputSchema: z.strictObject({ id: z.string() }) },
        async ({ id }) => {
          data.fetches.push(id);
          await data.pause;
          return result({ id, text: data.body, truncated: data.truncated });
        },
      );
      return server;
    },
    { logger: {} },
  );
  return { data, handler };
}

export async function notionVendor(fetchAvailable = true) {
  const { data, handler } = pages(fetchAvailable);
  const as = await authority(async (request) =>
    data.reject ? new Response(null, { status: 401 }) : handler.fetch(request),
  );
  as.data.issuer = issuer;
  const net = createConnectionTransport({
    clock: realClock,
    resolver: async () => ['93.184.216.34'],
  });
  const invalid = () => {
    throw new KodaError('net.unreachable');
  };
  function target(raw: string) {
    const url = new URL(checked(raw));
    if (url.origin !== issuer || url.search || url.hash || url.username || url.password) invalid();
    return url.pathname;
  }
  function credentials(request: Request, path: string) {
    const headers = new Headers(request.headers);
    const auth = headers.get('authorization');
    const valid =
      path === '/mcp'
        ? 'Bearer synthetic-access-' + as.data.refreshes
        : 'Bearer synthetic-management';
    if (auth !== null && (!['/mcp', '/client'].includes(path) || auth !== valid)) invalid();
    headers.delete('authorization');
    checked([...headers]);
  }
  function checkBody(path: string, body: string) {
    if (path !== '/token' && path !== '/revoke') {
      checked(body);
      return;
    }
    const form = new URLSearchParams(body);
    if (path === '/revoke') {
      const allowed = ['synthetic-access-', 'synthetic-refresh-'].map(
        (prefix) => prefix + as.data.refreshes,
      );
      if (!allowed.includes(form.get('token') ?? '')) invalid();
      form.delete('token');
    } else if (form.get('grant_type') === 'refresh_token') {
      if (form.get('refresh_token') !== 'synthetic-refresh-' + as.data.refreshes) invalid();
      form.delete('refresh_token');
    } else {
      if (form.get('code') !== 'test-code') invalid();
      form.delete('code');
    }
    checked([...form]);
  }
  async function forward(request: Request, path: string, mcp: boolean) {
    const body = request.body ? await request.text() : undefined;
    checkBody(path, body ?? '');
    const mapped = new Request(as.origin + path, {
      method: request.method,
      signal: request.signal,
      headers: request.headers,
      ...(body === undefined ? {} : { body }),
    });
    return net.send(
      mapped,
      mcp
        ? { kind: 'mcp', origin: as.origin }
        : {
            kind: 'mcp-oauth',
            serverOrigin: as.origin,
            allowedOrigins: [],
          },
    );
  }
  const transport: OAuthTransport = {
    async checkOAuth(raw, policy, signal) {
      target(raw);
      await net.checkOAuth(raw, policy, signal);
    },
    async send(request, policy) {
      const path = target(request.url);
      credentials(request, path);
      if (policy.kind === 'mcp') {
        if (
          policy.origin !== issuer ||
          request.url !== resource ||
          !request.headers.has('authorization')
        )
          invalid();
        return forward(request, path, true);
      }
      if (policy.kind !== 'mcp-oauth') return invalid();
      await net.checkOAuth(request.url, policy, request.signal);
      if (path === '/mcp')
        return new Response(null, {
          status: 401,
          headers: {
            'WWW-Authenticate': 'Bearer resource_metadata="' + issuer + '/prm", scope="read"',
          },
        });
      if (path === '/prm')
        return Response.json({
          resource,
          authorization_servers: [issuer],
          scopes_supported: ['read'],
        });
      return forward(request, path, false);
    },
  };
  let callback: string | undefined;
  const connections = {
    transport,
    async listen(input: Parameters<typeof listen>[0]) {
      const bound = await listen(input);
      callback = bound.uri;
      return bound;
    },
    async openExternal(raw: string, source: 'server') {
      const url = new URL(raw);
      const p = url.searchParams;
      if (!callback || p.get('redirect_uri') !== callback) invalid();
      callback = undefined;
      if (source !== 'server' || url.origin !== issuer || url.pathname !== '/authorize') invalid();
      if (p.get('resource') !== resource || p.get('code_challenge_method') !== 'S256') invalid();
      checked(raw);
      as.data.challenge = p.get('code_challenge') ?? '';
      await reply(url);
    },
  };
  return {
    data,
    oauth: as.data,
    connections,
    async close() {
      net.close();
      as.close();
      await handler.close();
    },
  };
}
