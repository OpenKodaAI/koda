import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { IntegrationCatalogueSchema } from '@koda/contracts/integration-catalogue';
import {
  type IntegrationAccountView,
  ConnectMethodSchema,
} from '@koda/contracts/entities/integrations';
import bundled from '../../../../resources/catalogue/integrations.json';
import { createIntegrationCatalogue, integrationViews } from './index';

const local = { principal: 'local-desktop', clientId: 'test' } as const;
const fresh = { kind: 'new' } as const;
it('L16 AC 1 validates every UI entry, evidence, guides and all listed delivery rows', async () => {
  const catalogue = createIntegrationCatalogue();
  const rows = IntegrationCatalogueSchema.parse(bundled).entries;
  const mock = readFileSync('src/renderer/src/mocks/integrations.ts', 'utf8')
    .split('const catalog:')[1]!
    .split('];')[0]!;
  const ids = [...mock.matchAll(/^ {4}id: '([^']+)'/gm)].map((m) => m[1]).sort();
  expect(ids).toHaveLength(39);
  ids.push('microsoft', 'magnific', 'higgsfield', 'vidiq', 'blender');
  ids.sort();
  expect(
    integrationViews(catalogue, new Map())
      .map((r) => r.id)
      .sort(),
  ).toEqual(ids);
  for (const row of rows) {
    expect(catalogue.get(row.id)).toEqual(row);
    expect(readFileSync('docs/research/integrations/guides/' + row.id + '.md', 'utf8')).toContain(
      row.name,
    );
    if (row.kind === 'link') continue;
    expect(readFileSync('docs/research/' + row.evidence, 'utf8')).toMatch(/2026-12-16|2027-01-02/);
    const methods = await catalogue.methods(row.id, fresh, local);
    expect(methods.map((m) => ConnectMethodSchema.parse(m).type)).toEqual(
      row.auth.map((m) => m.type),
    );
  }
});
it('L16 AC 1 rejects reordered credentials, missing evidence and weakened native tools at boot', () => {
  const rows = () => structuredClone(IntegrationCatalogueSchema.parse(bundled));
  const bad = rows();
  bad.entries.find((e) => e.id === 'github')!.auth.reverse();
  expect(() => createIntegrationCatalogue({ source: bad })).toThrow();
  const missing = rows();
  delete missing.entries.find((e) => e.id === 'linear')!.evidence;
  expect(() => createIntegrationCatalogue({ source: missing })).toThrow();
  const unsafe = rows();
  unsafe.entries
    .find((e) => e.id === 'shopify')!
    .native!.tools.find((t) => t.name === 'refund')!.classes = [];
  expect(() => createIntegrationCatalogue({ source: unsafe })).toThrow();
});
it('L16 AC 1 asks Microsoft only for the permissions of the scopes that are on', () => {
  const row = createIntegrationCatalogue().get('microsoft');
  for (const method of row.auth) {
    expect('scopes' in method && method.scopes).toEqual(['User.Read', 'offline_access']);
    expect('extraParams' in method && method.extraParams).toEqual({ prompt: 'select_account' });
  }
  // The service never lists `offline_access` as granted, so a scope that requires it stays closed.
  const required = row.scopes.flatMap((scope) => scope.oauthScopes ?? []);
  expect(required).not.toContain('offline_access');
  const on = row.scopes.filter((scope) => scope.defaultEnabled);
  expect(on.map(({ id }) => id)).toEqual(['read', 'sites.read', 'mail.read', 'calendar.read']);
  expect(on.every(({ access }) => access === 'read')).toBe(true);
});
it('L16 AC 1 keeps token and BYO alternatives without public registrations and probes CLI only for local callers', async () => {
  let requests = 0;
  const c = createIntegrationCatalogue({
    cliAvailable: async () => {
      requests++;
      return true;
    },
  });
  const github = await c.methods('github', fresh, local);
  expect(github.map((m) => m.available)).toEqual([true, true, true]);
  expect(github[1]).toMatchObject({
    type: 'device',
    fields: [{ name: 'clientId', secret: false, required: true }],
  });
  expect(
    (await c.methods('gitlab', fresh, { ...local, principal: 'device:x' }))[0]?.available,
  ).toBe(false);
  expect(requests).toBe(1);
  expect((await c.methods('pagerduty', fresh, local)).map((m) => m.available)).toEqual([
    false,
    true,
    true,
  ]);
  expect((await c.methods('gmail', fresh, local)).map((m) => m.available)).toEqual([false, false]);
  expect(
    (await createIntegrationCatalogue({ delivery: 'm6' }).methods('gmail', fresh, local)).map(
      (m) => m.available,
    ),
  ).toEqual([false, true]);
  expect((await c.methods('linear', fresh, local)).map((m) => m.available)).toEqual([true, true]);
  expect(() => c.get('__proto__')).toThrow();
});
it('L16 AC 2 preserves default priority, oldest date, agent union and unhealthy account in list summaries', () => {
  const common = {
    name: 'Ada',
    handle: '@ada',
    method: 'token',
    allowOnHosts: false,
    apiCredentialSet: false,
    apiScopes: [],
  } as const;
  const first: IntegrationAccountView = {
    ...common,
    id: 'acc_01J0000000000000000000000A',
    isDefault: false,
    status: 'expired' as const,
    connectedAt: '2026-01-01T00:00:00.000Z',
    agentIds: ['agt_01J0000000000000000000000A'],
    apiScopes: [],
  };
  const main: IntegrationAccountView = {
    ...first,
    id: 'acc_01J0000000000000000000000B',
    isDefault: true,
    status: 'connected' as const,
    connectedAt: '2026-02-01T00:00:00.000Z',
    name: 'Grace',
    agentIds: ['agt_01J0000000000000000000000B', ...first.agentIds],
  };
  const views = integrationViews(
    createIntegrationCatalogue(),
    new Map([['github', [first, main]]]),
  );
  expect(views.find((r) => r.id === 'github')).toMatchObject({
    accounts: [main, first],
    status: 'needs-attention',
    account: 'Grace · @ada',
    agentIds: main.agentIds,
    connectedAt: first.connectedAt,
  });
  expect(views.find((r) => r.id === 'gitlab')).toMatchObject({
    status: 'available',
    accounts: [],
    agentIds: [],
  });
});

it('L16 AC 1 isolates reads and keeps sensitive native and bridge operations behind write grants', () => {
  const c = createIntegrationCatalogue();
  const a = c.get('github');
  a.auth.length = 0;
  expect(c.get('github').auth).toHaveLength(3);
  for (const [id, name, risk] of [
    ['gmail', 'send_draft', 'send'],
    ['trello', 'archive_card', 'delete'],
    ['dropbox', 'create_shared_link', 'publish'],
    ['postgres', 'execute', 'delete'],
    ['shopify', 'refund', 'spend'],
    ['discord', 'reply', 'send'],
    ['telegram', 'reply_group', 'send'],
    ['whatsapp', 'send_template', 'send'],
  ] as const) {
    const row = c.get(id);
    const tool = row.native?.tools.find((t) => t.name === name);
    expect(tool?.classes).toContain(risk);
    expect(row.scopes.find((s) => s.id === tool?.scope)).toMatchObject({
      access: 'write',
      defaultEnabled: false,
    });
  }
  expect(c.get('linear').toolPolicy?.find((p) => p.match === 'create_comment')?.createdIdPath).toBe(
    'id',
  );
  expect(c.get('slack').toolPolicy?.find((p) => p.replyTool)?.suppressPreview).toEqual({
    arg: 'unfurl_links',
    value: false,
    also: [{ arg: 'unfurl_media', value: false }],
  });
});
it('L16 AC 1 confines the Telegram bot token to the native path', () => {
  const auth = createIntegrationCatalogue().get('telegram').auth;
  expect(auth).toMatchObject([{ type: 'token', transport: 'telegram-path' }]);
  expect(auth[0]).not.toHaveProperty('header');
});
it('L16 AC 1 keeps local credentials isolated, method fields distinct and regional choices bounded', async () => {
  const c = createIntegrationCatalogue({
    delivery: 'm7',
    cliAvailable: async () => {
      throw new Error('probe failed');
    },
  });
  const choices = await c.methods('github', fresh, local);
  expect(choices.map((m) => m.available)).toEqual([false, true, true]);
  expect(choices[1]).toMatchObject({
    type: 'device',
    fields: [{ name: 'clientId', secret: false, required: true }],
  });
  expect((await c.methods('docker', { kind: 'add' }, local))[0]?.available).toBe(false);
  expect(
    (await c.methods('trello', fresh, local)).map((m) => m.fields?.map((f) => f.name)),
  ).toEqual([[], ['apiKey', 'token']]);
  expect(
    (await c.methods('datadog', fresh, local)).map((m) => m.fields?.map((f) => f.name)),
  ).toEqual([[], ['token'], ['token', 'applicationKey']]);
  expect(c.get('datadog').regions?.map((r) => r.id)).toEqual([
    'us1',
    'us3',
    'us5',
    'eu1',
    'uk1',
    'ap1',
    'ap2',
  ]);
  expect(
    c
      .get('intercom')
      .regions?.filter((r) => !!r.mcpUrl)
      .map((r) => r.id),
  ).toEqual(['us', 'eu']);
  const wa = (await c.methods('whatsapp', fresh, local))[0];
  expect(wa?.fields?.filter((f) => f.secret).map((f) => f.name)).toEqual([
    'token',
    'phoneNumberId',
    'appSecret',
  ]);
  const rows = integrationViews(c, new Map(), 'm7', (id, scope) =>
    id === 'postgres' && scope === 'select' ? false : undefined,
  );
  expect(rows.find((r) => r.id === 'postgres')?.scopes.every((s) => !s.granted)).toBe(true);
});

it('L16 AC 3 requests only the identity and read scopes by default for each Dropbox client', () => {
  const row = createIntegrationCatalogue().get('dropbox');
  const methods = row.auth.filter((m) => m.type === 'oauth-pkce' || m.type === 'byo-oauth');
  expect(methods).toHaveLength(2);
  for (const method of methods)
    expect(method.scopes).toEqual([
      'account_info.read',
      'files.metadata.read',
      'files.content.read',
    ]);
});

it('L16 AC 14 rejects stale method indexes and never recommends an unavailable method', async () => {
  const source = structuredClone(bundled);
  const github = source.entries.find((e) => e.id === 'github');
  if (!github) throw new Error('missing GitHub fixture');
  Object.assign(github, { verifiedMethod: 0 });
  expect(() => createIntegrationCatalogue({ source })).toThrow();
  Object.assign(github, { verification: 'verified', verifiedMethod: 3 });
  expect(() => createIntegrationCatalogue({ source })).toThrow();
  Object.assign(github, { verifiedMethod: 0 });
  const methods = await createIntegrationCatalogue({ source }).methods('github', fresh, local);
  expect(methods.some((m) => 'preferred' in m && m.preferred)).toBe(false);
  expect(methods[2]).toMatchObject({ type: 'token', available: true });
  expect(methods[2]).not.toHaveProperty('reason');
});
