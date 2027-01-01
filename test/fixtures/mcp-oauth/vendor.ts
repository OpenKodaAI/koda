import {
  createMcpHandler,
  McpServer,
  inputRequired,
  inputResponse,
} from '@modelcontextprotocol/server';
import * as z from 'zod';
import { KodaError, realClock } from '../../../src/core/kernel';
import type { OAuthTransport } from '../../../src/core/provider-net';
import { authority, createConnectionTransport, listen, reply } from './index';

export async function localMcpVendor() {
  const controls = {
    tools: ['echo'],
    requests: 0,
    calls: 0,
    insufficientScope: false,
    rejectOnce: false,
    checkState: false,
    invalidStateStatus: 0,
    pkce: false,
    pauseBrowser: false,
    clientId: '',
    elicit: false,
  };
  const handler = createMcpHandler(
    () => {
      const peer = new McpServer({ name: 'fixture', version: '1' });
      for (const name of state.tools) {
        peer.registerTool(
          name,
          { inputSchema: z.object({ text: z.string() }) },
          async ({ text }, ctx) => {
            state.calls++;
            if (state.elicit) {
              const result = inputResponse(ctx.mcpReq.inputResponses, 'confirmation');
              if (result.kind !== 'elicit')
                return inputRequired({
                  inputRequests: {
                    confirmation: inputRequired.elicit({
                      message: 'Confirm',
                      requestedSchema: z.object({ confirm: z.boolean() }),
                    }),
                  },
                });
              return { content: [{ type: 'text', text: result.action }] };
            }
            return { content: [{ type: 'text', text }] };
          },
        );
      }
      return peer;
    },
    { logger: {} },
  );
  const as = await authority(async (request) => {
    state.requests++;
    if (state.rejectOnce) {
      state.rejectOnce = false;
      return new Response(null, { status: 401 });
    }
    if (state.insufficientScope)
      return new Response(null, {
        status: 403,
        headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="write"' },
      });
    return handler.fetch(request);
  });
  const state = Object.assign(as.data, controls);
  const net = createConnectionTransport({ clock: realClock });
  function local(raw: string) {
    if (new URL(raw).origin !== as.origin) throw new KodaError('net.unreachable');
  }
  const transport: OAuthTransport = {
    async send(request, policy) {
      local(request.url);
      return net.send(request, policy);
    },
    async checkOAuth(raw, policy, signal) {
      local(raw);
      await net.checkOAuth(raw, policy, signal);
    },
  };
  const connections = {
    transport,
    listen,
    testCimdUrl: 'https://fixture.test/oauth/client.json',
    async openExternal(raw: string, source: 'server') {
      local(raw);
      const url = new URL(raw);
      const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
      if (
        source !== 'server' ||
        redirect.hostname !== '127.0.0.1' ||
        redirect.pathname !== '/oauth/callback'
      )
        throw new KodaError('net.unreachable');
      state.clientId = url.searchParams.get('client_id') ?? '';
      state.pkce = url.searchParams.get('code_challenge_method') === 'S256';
      as.data.challenge = url.searchParams.get('code_challenge') ?? '';
      if (state.checkState) state.invalidStateStatus = await reply(url, { state: 'wrong' });
      if (!state.pauseBrowser) await reply(url);
    },
  };
  return {
    ...as,
    connections,
    data: state,
    async close() {
      net.close();
      as.close();
      await handler.close();
    },
  };
}
