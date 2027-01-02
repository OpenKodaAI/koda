import { describe, expect, it, vi } from 'vitest';
import { createMcpDialer } from './dialer';
import { KodaError, realClock } from '../../kernel';
import { boundFetch, type HttpAuthority } from './http';
import type { McpServerPolicy } from '../ports';

const policy: McpServerPolicy = {
  serverId: 'mcp_fixture',
  name: 'fixture',
  scope: { kind: 'workspace' },
  configHash: 'a'.repeat(64),
  callTimeoutMs: 5000,
  concurrency: 1,
};
const url = 'https://fixture.test/mcp';
function fixture(oauth = false) {
  const send = vi.fn<HttpAuthority['transport']['send']>(
    async () => new Response(null, { status: 202 }),
  );
  const refresh = vi.fn<HttpAuthority['refresh']>(
    async () => new Headers({ authorization: 'Bearer fixture-b' }),
  );
  const checkChallenge = vi.fn<HttpAuthority['checkChallenge']>(() => true);
  const stepUp = vi.fn<HttpAuthority['stepUp']>();
  const headers = vi.fn<HttpAuthority['headers']>(
    async () => new Headers({ authorization: 'Bearer fixture-a' }),
  );
  const authority = { transport: { send }, headers, refresh, stepUp, checkChallenge };
  const fetcher = boundFetch(authority, policy, {
    transport: 'http',
    url,
    headers: new Headers({ 'X-Client': 'fixture' }),
    oauth,
  });
  return { send, refresh, headers, stepUp, fetcher, checkChallenge };
}
/** A server from before the version question, which it answers with `status`. */
function olderServer(status: number, protocolVersion: string) {
  const asked: string[] = [];
  const { send: _, fetcher: __, ...authority } = fixture();
  const send = async (request: Request) => {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const message = (await request.json()) as { id?: number; method: string };
    asked.push(message.method);
    if (message.method === 'server/discover')
      return new Response('<html>not here</html>', { status });
    if (message.method !== 'initialize') return new Response(null, { status: 202 });
    const result = {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'older', version: '1' },
    };
    return Response.json({ jsonrpc: '2.0', id: message.id, result });
  };
  const dialer = createMcpDialer({
    ...authority,
    version: 'test',
    clock: realClock,
    transport: { send },
  });
  const connect = () =>
    dialer.connect(
      policy,
      { transport: 'http', url, headers: new Headers(), oauth: false },
      new AbortController().signal,
    );
  return { connect, asked };
}
describe('MCP physical requests', () => {
  it.each([400, 404, 405, 500, 501])(
    'L15 AC 47: a server that answers the version question with %i is asked the older way',
    async (status) => {
      const { connect, asked } = olderServer(status, '2025-06-18');
      const peer = await connect();
      expect(peer.protocolVersion).toBe('2025-06-18');
      expect(asked.slice(0, 2)).toEqual(['server/discover', 'initialize']);
      await peer.close();
    },
  );
  it('L15 AC 47: speaks every version of Streamable HTTP, and none before it', async () => {
    const peer = await olderServer(404, '2025-03-26').connect();
    expect(peer.protocolVersion).toBe('2025-03-26');
    await peer.close();
    await expect(olderServer(404, '2024-11-05').connect()).rejects.toMatchObject({
      code: 'mcp.protocol_version_unsupported',
    });
  });
  it('retains only local network codes when negotiation fails', async () => {
    const { send, refresh, headers, stepUp, checkChallenge } = fixture();
    const dialer = createMcpDialer({
      version: 'test',
      clock: realClock,
      transport: { send },
      headers,
      refresh,
      stepUp,
      checkChallenge,
    });
    const connect = () =>
      dialer.connect(
        policy,
        { transport: 'http', url, headers: new Headers(), oauth: false },
        new AbortController().signal,
      );
    for (const code of ['net.timeout', 'net.unreachable'] as const) {
      send.mockRejectedValueOnce(new KodaError(code, { detail: 'private diagnostic' }));
      const error: unknown = await connect().catch((cause: unknown) => cause);
      expect(error).toMatchObject({ code });
      expect(error).not.toHaveProperty('cause', expect.anything());
      expect(JSON.stringify(error)).not.toContain('private diagnostic');
    }
    send.mockRejectedValueOnce(new Error('net.timeout'));
    await expect(connect()).rejects.toMatchObject({ code: 'mcp.not_running' });
  });
  it('L15 AC 43: confines configured headers to the reviewed endpoint, rejecting all redirects', async () => {
    const { send, fetcher } = fixture();
    send.mockResolvedValueOnce(
      new Response(null, { status: 307, headers: { Location: 'https://other.test/mcp' } }),
    );
    await expect(fetcher(url, { method: 'POST', body: '{}' })).rejects.toMatchObject({
      code: 'mcp.transport_unsupported',
    });
    for (const target of [
      'https://other.test/mcp',
      'https://fixture.test/other',
      url + '?extra=1',
    ]) {
      await expect(fetcher(target)).rejects.toMatchObject({ code: 'net.blocked_scheme' });
    }
    expect(send).toHaveBeenCalledTimes(1);
    const [request, destination] = send.mock.calls[0]!;
    expect(request.headers.get('X-Client')).toBe('fixture');
    expect(request.redirect).toBe('error');
    expect(request.credentials).toBe('omit');
    expect(destination).toEqual({ kind: 'mcp', origin: 'https://fixture.test' });
  });
  it('binds the rejected header snapshot to one refresh and stops at a second 401', async () => {
    const { send, fetcher, refresh, headers, stepUp } = fixture(true);
    send.mockImplementation(async () => new Response(null, { status: 401 }));
    await expect(fetcher(url, { method: 'POST', body: '{}' })).rejects.toMatchObject({
      code: 'mcp.auth_required',
    });
    expect(stepUp).toHaveBeenCalledExactlyOnceWith({
      owner: { serverId: policy.serverId },
      resource: url,
      peer: { serverId: policy.serverId, configHash: policy.configHash },
    });
    expect(headers).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh.mock.calls[0]?.[0]).toEqual({
      resource: url,
      owner: { serverId: policy.serverId },
    });
    expect(refresh.mock.calls[0]?.[1].get('authorization')).toBe('Bearer fixture-a');
    expect(send.mock.calls.map(([req]) => req.headers.get('authorization'))).toEqual([
      'Bearer fixture-a',
      'Bearer fixture-b',
    ]);
  });
  it('L15 AC 43: reports only requested scopes for step-up without replaying the call', async () => {
    const { send, fetcher, stepUp, refresh } = fixture(true);
    send.mockResolvedValueOnce(
      new Response(null, {
        status: 403,
        headers: {
          'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="edit read edit"',
        },
      }),
    );
    await expect(fetcher(url, { method: 'POST' })).rejects.toMatchObject({
      code: 'mcp.auth_required',
    });
    expect(stepUp).toHaveBeenCalledWith({
      owner: { serverId: policy.serverId },
      resource: url,
      scopes: ['edit', 'read'],
      peer: { serverId: policy.serverId, configHash: policy.configHash },
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('L15 AC 43: only an OAuth rejection can start an interactive grant after refresh fails', async () => {
    const delegated = fixture(true);
    delegated.send.mockResolvedValueOnce(new Response(null, { status: 401 }));
    delegated.refresh.mockRejectedValueOnce(new KodaError('mcp.auth_required'));
    await expect(delegated.fetcher(url, { method: 'POST' })).rejects.toMatchObject({
      code: 'mcp.auth_required',
    });
    expect(delegated.stepUp).toHaveBeenCalledExactlyOnceWith({
      owner: { serverId: policy.serverId },
      peer: { serverId: policy.serverId, configHash: policy.configHash },
      resource: url,
    });
    expect(delegated.send).toHaveBeenCalledOnce();
    const basic = fixture();
    basic.send.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(basic.fetcher(url)).rejects.toMatchObject({ code: 'mcp.auth_required' });
    expect(basic.stepUp).not.toHaveBeenCalled();
    const outage = fixture(true);
    outage.send.mockResolvedValueOnce(new Response(null, { status: 401 }));
    outage.refresh.mockRejectedValueOnce(new KodaError('net.timeout'));
    await expect(outage.fetcher(url)).rejects.toMatchObject({ code: 'net.timeout' });
    expect(outage.stepUp).not.toHaveBeenCalled();
  });
  it.each([401, 403] as const)(
    'L15 AC 43: a late %i cannot challenge a replacement grant',
    async (status) => {
      const { send, fetcher, stepUp, checkChallenge, refresh, headers } = fixture(true);
      checkChallenge.mockReturnValueOnce(false);
      if (status === 401) send.mockResolvedValueOnce(new Response(null, { status: 401 }));
      send.mockResolvedValueOnce(
        new Response(null, {
          status,
          headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="read"' },
        }),
      );
      await expect(fetcher(url, { method: 'POST' })).rejects.toMatchObject({
        code: 'mcp.auth_required',
      });
      const sent = await (status === 401 ? refresh : headers).mock.results[0]?.value;
      expect(checkChallenge).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ resource: url }),
        sent,
        status,
      );
      expect(checkChallenge.mock.calls[0]?.[1]).toBe(sent);
      expect(stepUp).not.toHaveBeenCalled();
    },
  );
  it('rejects legacy SSE, ambient cookies and private transport diagnostics', async () => {
    const { send, fetcher } = fixture();
    await expect(fetcher(url, { headers: { Cookie: 'fixture' } })).rejects.toBeInstanceOf(
      KodaError,
    );
    for (const status of [404, 405]) {
      send.mockResolvedValueOnce(new Response(null, { status }));
      await expect(fetcher(url, { method: 'POST' })).rejects.toMatchObject({
        code: 'mcp.transport_unsupported',
      });
    }
    send.mockRejectedValueOnce(new Error('private detail'));
    await expect(fetcher(url)).rejects.toMatchObject({ code: 'mcp.not_running' });
    expect(send).toHaveBeenCalledTimes(3);
  });
});
