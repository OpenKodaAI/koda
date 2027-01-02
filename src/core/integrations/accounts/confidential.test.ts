import { expect, it } from 'vitest';
import { KODA_OAUTH_REDIRECTS } from '@koda/contracts/oauth';
import { listenOAuth } from '../../provider-net';
import { caller, count, f, redirectFixture } from '../../../../test/fixtures/mcp-oauth/harness';
import { createIntegrationCatalogue } from '../catalogue';
import { fixture, run, who } from './fixture';

it('L16 AC 3 and L16 AC 4: fresh confidential forms reuse only the same bound registration', async () => {
  const { accounts, deps, identity } = fixture();
  const id = 'github';
  const issuer = 'https://issuer.test';
  const entry = deps.catalogue.get(id);
  entry.auth = [
    {
      type: 'byo-oauth',
      confidential: true,
      authorizeUrl: issuer + '/authorize',
      tokenUrl: issuer + '/token',
      revokeUrl: issuer + '/revoke',
      issuer,
      guideUrl: issuer,
    },
  ];
  deps.catalogue = createIntegrationCatalogue({ source: { version: 1, entries: [entry] } });
  redirectFixture(issuer);
  const { api, store } = deps.secrets;
  async function submit(value: string, accountId?: string) {
    const {
      value: { requestId },
    } = await api.createForm(
      {
        purposeKey: 'integrations.client',
        target: { kind: 'integration-connect', id },
        fields: [
          {
            name: 'clientSecret',
            kind: 'secret',
            required: true,
            label: 'OAuth',
            secretKind: 'generic',
          },
        ],
      },
      caller.principal,
    );
    await api.submitForm({ requestId, values: { clientSecret: value } }, caller.principal);
    const event = await run(accounts, {
      id,
      method: 'byo-oauth',
      mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'add' },
      input: { clientId: 'fixture-app', secretFormId: requestId },
    });
    return { event, requestId };
  }
  const synthetic = 'fixture-confidential';
  const first = (await submit(synthetic)).event;
  expect(first?.state).toBe('completed');
  if (first?.state !== 'completed') return;
  const again = await submit(synthetic, first.accountId);
  expect(again.event).toMatchObject({ state: 'completed', accountId: first.accountId });
  expect(() => store.peekForm(again.requestId)).toThrow('secure_form.answered');
  const changed = await submit('fixture-different');
  expect(changed.event).toMatchObject({ state: 'failed', error: { code: 'db.conflict' } });
  expect(() => store.peekForm(changed.requestId)).toThrow('secure_form.answered');
  expect(f.browser).toHaveBeenCalledTimes(2);
  identity.mockResolvedValueOnce({ ...who, externalId: '78' });
  expect((await submit(synthetic)).event).toMatchObject({ state: 'completed' });
  expect(f.as.data.authenticated).toBe(true);
  expect(count()).toBe(2);
  expect(f.t.db.conn.prepare('select id from mcp_oauth_clients').all()).toHaveLength(1);
  expect(
    f.t.db.conn
      .prepare("select id from secrets where owner_kind='mcp' and owner_id glob 'oac_*'")
      .all(),
  ).toHaveLength(1);
});

it('L16 AC 55: a vendor that takes only the name gets a redirect to localhost, without a secret', async () => {
  const { accounts, deps } = fixture();
  const issuer = 'https://issuer.test';
  const entry = deps.catalogue.get('github');
  entry.auth = [
    {
      type: 'byo-oauth',
      redirectHost: 'localhost',
      authorizeUrl: issuer + '/authorize',
      tokenUrl: issuer + '/token',
      issuer,
      guideUrl: issuer,
    },
  ];
  deps.catalogue = createIntegrationCatalogue({ source: { version: 1, entries: [entry] } });
  redirectFixture(issuer);
  f.deps.listen = listenOAuth;
  const event = await run(accounts, {
    id: 'github',
    method: 'byo-oauth',
    mode: { kind: 'add' },
    input: { clientId: 'fixture-app' },
  });
  expect(event?.state).toBe('completed');
  const sent = new URL(f.browser.mock.calls[0]?.[0] ?? '').searchParams;
  expect(sent.get('redirect_uri')).toBe(KODA_OAUTH_REDIRECTS[0].replace('127.0.0.1', 'localhost'));
});
