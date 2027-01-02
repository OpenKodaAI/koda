import { describe, expect, it } from 'vitest';
import bundled from '../../resources/catalogue/integrations.json';
import { IntegrationCatalogueSchema } from './integration-catalogue';
import { copiedFields, integrationFields, setupOf } from './integration-fields';
import { credentialShape, setupSteps } from './integration-setup';
import { KODA_OAUTH_REDIRECTS } from './oauth';
import { isOpenableExternalUrl } from './security/external-url';

const { entries } = IntegrationCatalogueSchema.parse(bundled);
const methods = entries.flatMap((row) => row.auth.map((method) => ({ id: row.id, row, method })));
const find = (id: string, type: string) => {
  const found = methods.find((item) => item.id === id && item.method.type === type);
  if (!found) throw new Error(`no ${type} at ${id}`);
  return found;
};
const method = (id: string, type: string) => find(id, type).method;
const stepsOf = (id: string, type: string) => {
  const found = find(id, type);
  return setupSteps(found.row, found.method) ?? [];
};

describe('L16 §5.1.1: setting an app up at its service', () => {
  it('opens only pages over HTTPS, and a placeholder names a field of the method', () => {
    for (const { id, row, method } of methods)
      for (const { page } of setupSteps(row, method) ?? []) {
        if (!page) continue;
        const names = integrationFields(id, method).map(({ name }) => name);
        const link = page.replace(/\{(\w+)\}/g, (_, name: string) => {
          expect(names).toContain(name);
          return 'x';
        });
        expect(isOpenableExternalUrl(link, 'link'), link).toBe(true);
      }
  });

  it('has a page for every way in that asks for a credential, but for the ones left out on purpose', () => {
    const without = methods
      .filter(
        ({ id, row, method }) => integrationFields(id, method).length && !setupSteps(row, method),
      )
      .map(({ id, method }) => `${id}:${method.type}`);
    expect([...new Set(without)].sort()).toEqual([
      'datadog:token',
      'intercom:token',
      'mongodb:connection-string',
      'postgres:connection-string',
      'redis:connection-string',
      'shopify:token',
    ]);
  });

  it('fills the app of Slack in from the manifest of the catalogue', () => {
    for (const type of ['token', 'byo-oauth']) {
      const [step] = stepsOf('slack', type);
      const manifest: unknown = JSON.parse(
        new URL(step?.page ?? '').searchParams.get('manifest_json') ?? '',
      );
      expect(manifest).toMatchObject({ settings: { is_mcp_enabled: true } });
    }
  });

  it('tells a credential by its shape, and takes none where a method has two secrets', () => {
    const fits = (id: string, type: string, field: string, text: string) =>
      new RegExp(`^(?:${credentialShape(id, method(id, type).type, field)})$`).test(text);
    expect(fits('github', 'token', 'token', 'github_pat_' + 'a1'.repeat(41))).toBe(true);
    expect(fits('github', 'token', 'token', 'https://github.com')).toBe(false);
    const client = '12-ab3.apps.googleusercontent.com';
    expect(fits('gmail', 'byo-oauth', 'clientId', client)).toBe(true);
    expect(fits('gmail', 'byo-oauth', 'clientSecret', client)).toBe(false);
    expect(copiedFields('gmail', method('gmail', 'byo-oauth')).map(({ name }) => name)).toEqual([
      'clientId',
      'clientSecret',
    ]);
    expect(copiedFields('trello', method('trello', 'authorize-token'))).toHaveLength(0);
    expect(
      setupOf(find('whatsapp', 'token').row, method('whatsapp', 'token')).takesCopied,
    ).toBeUndefined();
  });

  it('copies the addresses that Koda answers at, in the spelling that the service takes', () => {
    const copied = (id: string) =>
      stepsOf(id, 'byo-oauth')
        .flatMap(({ copy }) => [...(copy ?? [])])
        .filter((value) => value.startsWith('http'));
    for (const id of ['dropbox', 'asana', 'pagerduty'])
      expect(copied(id), id).toEqual([...KODA_OAUTH_REDIRECTS]);
    // These forms take one address.
    for (const id of ['zoom', 'bitbucket'])
      expect(copied(id), id).toEqual([KODA_OAUTH_REDIRECTS[0]]);
    expect(copied('hubspot')).toEqual(
      KODA_OAUTH_REDIRECTS.map((uri) => uri.replace('127.0.0.1', 'localhost')),
    );
    expect(copied('microsoft')).toEqual(['http://localhost/oauth/callback']);
    for (const id of ['hubspot', 'microsoft', 'slack'])
      expect(method(id, 'byo-oauth'), id).toMatchObject({ redirectHost: 'localhost' });
  });

  it('names every scope that the entry can ask for, where the person picks them', () => {
    const copied = (id: string, type: string) =>
      stepsOf(id, type)
        .flatMap(({ copy }) => [...(copy ?? [])])
        .filter((value) => !value.startsWith('http'));
    for (const id of ['dropbox', 'zoom', 'pagerduty']) {
      const { row, method: auth } = find(id, 'byo-oauth');
      const all = [
        ...('scopes' in auth ? (auth.scopes ?? []) : []),
        ...row.scopes.flatMap(({ oauthScopes }) => oauthScopes ?? []),
      ];
      expect(copied(id, 'byo-oauth'), id).toEqual([...new Set(all)]);
    }
    // The access to write is asked for later, and an app without it would refuse that.
    expect(copied('dropbox', 'byo-oauth')).toContain('files.content.write');
    expect(copied('gitlab', 'device')).toEqual(['api', 'read_user']);
  });

  it('leaves the steps out where somebody supplied an app', () => {
    const { row, method: auth } = find('github', 'device');
    expect(setupSteps(row, auth)).toHaveLength(1);
    expect(setupSteps(row, { ...auth, clientId: 'supplied' } as typeof auth)).toBeUndefined();
  });

  it('asks for the secret of a Google app, which its token endpoint needs', () => {
    for (const id of ['gmail', 'google-calendar', 'google-drive', 'youtube'])
      expect(
        integrationFields(id, method(id, 'byo-oauth')).map(({ name }) => name),
        id,
      ).toEqual(['clientId', 'clientSecret']);
  });
});
