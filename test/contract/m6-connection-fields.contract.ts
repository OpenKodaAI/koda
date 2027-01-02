import { expect, it } from 'vitest';
import type { ConnectMethodType, ConnectionOptions } from '@koda/contracts/entities/integrations';
import { LEGS, mockTransport } from './transport';
const mode = { kind: 'new' } as const;
for (const leg of LEGS)
  it.skipIf(!leg.enabled)(
    'L16 AC 1 and L16 AC 10: ' +
      leg.name +
      ' offers a device login with a required public application ID',
    async () => {
      const backend = await leg.factory('empty');
      try {
        const api = backend.client.integrations;
        for (const id of ['github', 'gitlab']) {
          const method = (await api.connectMethods({ id, mode })).find((m) => m.type === 'device');
          expect(method).toMatchObject({
            available: true,
            fields: [{ name: 'clientId', secret: false, required: true }],
          });
          for (const input of [{}, { clientId: '   ' }]) {
            const { value } = await api.startConnect({ id, mode, method: 'device', input });
            const events = [];
            for await (const frame of await api.connectFlow(value))
              if (frame.type === 'items') events.push(...frame.items);
            expect(events.at(-1)).toMatchObject({
              state: 'failed',
              error: { code: 'integrations.method_unavailable' },
            });
            expect(events.map((e) => e.state)).not.toContain('awaiting-user');
          }
        }
      } finally {
        await backend.close();
      }
    },
    30000,
  );
for (const leg of LEGS)
  it.skipIf(!leg.enabled)(
    'L16 AC 1, L16 AC 27: ' + leg.name + ' preserves method fields and explicit region boundaries',
    async () => {
      const backend = await leg.factory('empty');
      try {
        const api = backend.client.integrations;
        const fields = async (id: string, type: ConnectMethodType) => {
          const methods = await api.connectMethods({ id, mode });
          return methods
            .filter((m) => m.type === type)
            .map((m) => m.fields?.map((f) => [f.name, f.secret]));
        };
        expect(await fields('zoom', 'client-credentials')).toEqual([
          [
            ['accountId', true],
            ['clientId', true],
            ['clientSecret', true],
          ],
        ]);
        expect(await fields('shopify', 'token')).toEqual([
          [
            ['token', true],
            ['account', false],
          ],
        ]);
        expect(await fields('bitbucket', 'token')).toEqual([
          [
            ['token', true],
            ['email', true],
          ],
        ]);
        expect(await fields('dropbox', 'byo-oauth')).toEqual([[['clientId', false]]]);
        for (const id of ['gmail', 'pagerduty'])
          expect(await fields(id, 'byo-oauth')).toEqual([
            [
              ['clientId', false],
              ['clientSecret', true],
            ],
          ]);
        const own = (await api.connectMethods({ id: 'dropbox', mode })).find(({ setup }) => setup);
        expect(own?.setup?.map(({ text }) => text.key)).toEqual(
          ['dropboxApp', 'dropboxRedirects', 'dropboxScopes'].map((s) => 'integrations.setup.' + s),
        );
        // An app without the access to write would refuse it when a person turns it on.
        expect(own?.setup?.at(-1)?.copy).toContain('files.content.write');
        const github = await api.connectMethods({ id: 'github', mode });
        const token = github.find((method) => method.type === 'token');
        expect(token).toMatchObject({ takesCopied: true, setup: [{ page: expect.any(String) }] });
        expect(github.find((method) => method.type === 'device')?.last).toBe(true);
        expect(await api.connectMethods({ id: 'zoom', mode })).toContainEqual(
          expect.objectContaining({
            type: 'oauth-pkce',
            available: false,
            reason: { key: 'integrations.registration_missing', params: { name: 'Zoom' } },
          }),
        );
        expect(await api.connectMethods({ id: 'trello', mode })).toMatchObject([
          { type: 'oauth-mcp', available: true },
          { type: 'authorize-token', available: true },
        ]);
        const id = 'intercom';
        expect((await api.get({ id })).regions).toMatchObject([
          { id: 'us' },
          { id: 'eu' },
          { id: 'au', mcp: false },
        ]);
        const { value } = await api.startConnect({
          id,
          mode,
          method: 'oauth-mcp',
          input: { region: 'au' },
        });
        const states = [];
        for await (const frame of await api.connectFlow(value))
          if (frame.type === 'items') states.push(...frame.items);
        expect(states).toContainEqual(
          expect.objectContaining({
            state: 'failed',
            error: expect.objectContaining({ code: 'integrations.method_unavailable' }),
          }),
        );
        expect(states.map((e) => e.state)).not.toContain('opening-browser');
      } finally {
        await backend.close();
      }
    },
    30000,
  );
it.each([
  {
    id: 'shopify',
    options: { account: 'test-store' },
    site: 'https://test-store.myshopify.com',
    other: { account: 'second-store' },
  },
  {
    id: 'intercom',
    options: { region: 'eu' },
    site: 'https://api.eu.intercom.io',
    other: { region: 'au' },
  },
])(
  'L16 AC 3: $id rejects a different destination before consuming the mock form',
  async ({ id, options, site, other }) => {
    const backend = await mockTransport('empty');
    try {
      const { integrations: api, secrets } = backend.client;
      async function submit() {
        const {
          value: { requestId },
        } = await secrets.createForm({
          purposeKey: 'integrations.connect',
          target: { kind: 'integration-connect', id },
          fields: [
            {
              name: 'token',
              label: 'Token',
              kind: 'secret',
              required: true,
              secretKind: 'api-key',
            },
          ],
        });
        await secrets.submitRequested({ requestId, value: 'test fixture' });
        return requestId;
      }
      async function open(secretFormId: string, input: ConnectionOptions, accountId?: string) {
        const { value } = await api.startConnect({
          id,
          method: 'token',
          input: { ...input, secretFormId },
          mode: accountId ? { kind: 'reconnect', accountId } : mode,
        });
        for await (const frame of await api.connectFlow(value)) {
          if (frame.type !== 'items') continue;
          for (const event of frame.items) {
            if (event.state === 'needs-name')
              await api.nameAccount({ ...value, name: 'Case', handle: 'demo' });
            if (event.state === 'failed') return event.error.code;
            if (event.state === 'completed') return event.accountId;
          }
        }
        throw new Error('No terminal event');
      }
      const accountId = await open(await submit(), options);
      expect((await api.get({ id })).accounts).toMatchObject([
        { id: accountId, site, ...('region' in options ? { region: 'eu' } : {}) },
      ]);
      const next = await submit();
      expect(await open(next, other, accountId)).toBe('integrations.account_mismatch');
      expect(await open(next, {}, accountId)).toBe(accountId);
    } finally {
      await backend.close();
    }
  },
);
