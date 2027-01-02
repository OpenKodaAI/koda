import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { makeCanary } from '../../../../test/canaries';
import type { OAuthTransport } from '../../provider-net';
import * as testing from '../testing';
import { desktopFixture } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function regional() {
  const hosts: string[] = [];
  const transport: OAuthTransport = {
    async checkOAuth(url) {
      hosts.push(new URL(url).hostname);
      throw new Error('No MCP discovery here');
    },
    async send(req) {
      hosts.push(new URL(req.url).hostname);
      return Response.json({ id: '42', name: 'Fixture' });
    },
  };
  const open = testing.openTestCore;
  const boot = vi
    .spyOn(testing, 'openTestCore')
    .mockImplementation((config, dir, overrides) =>
      open(config, dir, { ...overrides, connections: { transport } }),
    );
  onTestFinished(() => boot.mockRestore());
  const { client } = await desktop();
  const { integrations: api, secrets } = client;
  const id = 'intercom';
  async function token() {
    const {
      value: { requestId },
    } = await secrets.createForm({
      purposeKey: 'integrations.connect',
      target: { kind: 'integration-connect', id },
      fields: [
        { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
    });
    await secrets.submitRequested({ requestId, value: makeCanary() });
    return requestId;
  }
  async function connect(region: string, method: 'token' | 'oauth-mcp', accountId?: string) {
    const { value } = await api.startConnect({
      id,
      method,
      mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'new' },
      input: { region, ...(method === 'token' ? { secretFormId: await token() } : {}) },
    });
    for await (const frame of await api.connectFlow(value)) {
      if (frame.type !== 'items') continue;
      for (const event of frame.items)
        if (event.state === 'failed' || event.state === 'completed') return event;
    }
    throw new Error('No account decision');
  }
  return { hosts, api, connect };
}
it.each([
  // The server of Europe is the only one that may hear of an account there.
  ['eu', 'mcp.oauth_metadata_invalid', ['mcp.eu.intercom.com']],
  ['au', 'integrations.method_unavailable', []],
] as const)(
  'L16 AC 1, L16 AC 27: Intercom %s never reaches the MCP of the US and keeps the native region',
  async (region, code, before) => {
    const { connect, hosts, api } = await regional();
    const failed = await connect(region, 'oauth-mcp');
    expect(failed).toMatchObject({
      state: 'failed',
      error: { code },
    });
    expect(hosts).toEqual(before);
    hosts.length = 0;
    const event = await connect(region, 'token');
    expect(event).toMatchObject({ state: 'completed' });
    if (event.state !== 'completed') throw new Error(event.error.code);
    expect(hosts).toEqual(['api.' + region + '.intercom.io']);
    expect((await api.get({ id: 'intercom' })).accounts).toMatchObject([
      { id: event.accountId, region },
    ]);
    const mismatch = await connect('us', 'token', event.accountId);
    expect(mismatch).toMatchObject({
      state: 'failed',
      error: { code: 'integrations.account_mismatch' },
    });
    expect(hosts).toHaveLength(1);
  },
);
