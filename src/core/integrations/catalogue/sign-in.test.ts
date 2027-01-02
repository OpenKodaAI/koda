import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { KODA_OAUTH_REDIRECTS } from '@koda/contracts/oauth';
import en from '../../../renderer/src/features/integrations/i18n/en.json';
import pt from '../../../renderer/src/features/integrations/i18n/pt-BR.json';
import { createIntegrationCatalogue, integrationViews, readClients } from './index';

const local = { principal: 'local-desktop', clientId: 'test' } as const;
const fresh = { kind: 'new' } as const;
const all = () => createIntegrationCatalogue({ delivery: 'm7' });
const offered = async (id: string, catalogue = all()) =>
  (await catalogue.methods(id, fresh, local)).filter((m) => m.available);

it.each([
  ...['linear', 'jira', 'confluence', 'notion', 'sentry', 'supabase', 'cloudflare', 'datadog'],
  ...['hugging-face', 'bitbucket', 'clickup', 'airtable', 'intercom', 'stripe', 'zapier', 'trello'],
])('L16 AC 47: %s signs in through the browser with no app to register', async (id) => {
  expect((await offered(id))[0]).toMatchObject({ type: 'oauth-mcp', fields: [] });
});

const own = [
  ...(['gmail', 'google-calendar', 'google-drive', 'youtube'] as const).map(
    (id) => [id, true] as const,
  ),
  ...(['dropbox', 'microsoft', 'zoom', 'slack'] as const).map((id) => [id, false] as const),
  ...(['asana', 'hubspot', 'pagerduty'] as const).map((id) => [id, true] as const),
] as const;
it.each(own)(
  'L16 AC 48: %s leads through an app of one’s own, and asks for a secret: %s',
  async (id, secret) => {
    const [first] = await offered(id);
    expect(first?.type).toBe('byo-oauth');
    expect(first?.fields?.map((f) => f.name)).toEqual(
      secret ? ['clientId', 'clientSecret'] : ['clientId'],
    );
    expect(first?.setup?.length).toBeGreaterThanOrEqual(3);
  },
);

it('L16 AC 48: the steps carry the exact redirect and every permission that Koda can ask for', async () => {
  const steps = async (id: string) =>
    (await offered(id)).find((m) => m.type === 'byo-oauth')?.setup?.flatMap((s) => s.copy ?? []);
  const named = KODA_OAUTH_REDIRECTS.map((uri) => uri.replace('127.0.0.1', 'localhost'));
  expect(await steps('hubspot')).toEqual(named);
  expect(await steps('microsoft')).toEqual([named[0]]);
  expect(await steps('dropbox')).toEqual([
    'account_info.read files.metadata.read files.content.read files.content.write sharing.write',
    ...KODA_OAUTH_REDIRECTS,
  ]);
  const slack = (await offered('slack'))[0];
  expect(slack?.setup?.some((s) => s.manifest)).toBe(true);
  expect(JSON.parse(slack?.manifest ?? '')).toMatchObject({
    oauth_config: { redirect_urls: named, pkce_enabled: true },
  });
});

it('L16 AC 48: every step has its sentence in both languages', () => {
  const text = (bundle: unknown, key: string) =>
    key
      .split('.')
      .slice(1)
      .reduce<unknown>(
        (at, part) => (typeof at === 'object' && at ? Reflect.get(at, part) : undefined),
        bundle,
      );
  for (const row of all().entries())
    for (const auth of row.auth)
      for (const step of ('setup' in auth && auth.setup) || [])
        for (const bundle of [en, pt])
          expect(text(bundle, 'integrations.setup.' + step.text), step.text).toBeTypeOf('string');
});

it('L16 AC 49: nobody is warned about a method that merely waits for a check of ours', async () => {
  const catalogue = all();
  for (const row of catalogue.entries())
    for (const method of await catalogue.methods(row.id, fresh, local))
      if (method.available) expect(method.reason, row.id + ' ' + method.type).toBeUndefined();
});

it('L16 AC 49: a closed method says what is missing by name', async () => {
  const vercel = await all().methods('vercel', fresh, local);
  expect(vercel).toMatchObject([
    {
      available: false,
      reason: { key: 'integrations.registration_missing', params: { name: 'Vercel' } },
    },
    { type: 'token', available: true },
  ]);
  expect((await all().methods('github', fresh, local))[0]?.reason).toEqual({
    key: 'integrations.cli_missing',
    params: { tool: 'gh' },
  });
});

function supplied(text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'koda-clients-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'oauth-clients.json');
  writeFileSync(file, text);
  return file;
}
it('L16 AC 50: an app that somebody registered lights up its browser sign-in without a new build', async () => {
  const clients = readClients(
    supplied(JSON.stringify({ version: 1, clients: { dropbox: { clientId: 'public-app' } } })),
  );
  const catalogue = createIntegrationCatalogue({ delivery: 'm7', clients });
  expect((await offered('dropbox', catalogue))[0]).toMatchObject({
    type: 'oauth-pkce',
    fields: [],
  });
  expect(catalogue.get('dropbox').auth[0]).toMatchObject({ clientId: 'public-app' });
  expect((await offered('zoom', catalogue))[0]?.type).toBe('byo-oauth');
});
it('L16 AC 50: the file of a person wins over the build, and a broken one is reported and left aside', () => {
  const build = { version: 1, clients: { zoom: { clientId: 'a' }, dropbox: { clientId: 'b' } } };
  const file = supplied(JSON.stringify({ version: 1, clients: { zoom: { clientId: 'mine' } } }));
  expect(readClients(file, undefined, build)).toEqual({
    zoom: { clientId: 'mine' },
    dropbox: { clientId: 'b' },
  });
  const reported: string[] = [];
  const broken = supplied('{"version":1,"clients":{"zoom":{"clientId":"x","token":"y"}}}');
  expect(readClients(broken, (error) => reported.push(error.code), build)).toEqual(build.clients);
  expect(reported).toEqual(['core.invalid_config']);
  expect(readClients(join(tmpdir(), 'koda-no-such-file.json'), undefined, build)).toEqual(
    build.clients,
  );
  expect(() => readClients(undefined, undefined, { version: 2 })).toThrow();
});

it('L16 AC 27: only a site without an MCP server of the vendor is marked', () => {
  const rows = integrationViews(all(), new Map());
  const sites = (id: string) => rows.find((row) => row.id === id)?.regions;
  expect(sites('intercom')).toEqual([
    { id: 'us', label: 'US' },
    { id: 'eu', label: 'EU' },
    { id: 'au', label: 'AU', mcp: false },
  ]);
  expect(sites('datadog')?.some((site) => site.mcp === false)).toBe(false);
  expect(sites('pagerduty')?.map((site) => site.id)).toEqual(['us', 'eu']);
});
