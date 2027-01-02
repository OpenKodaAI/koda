import { describe, expect, it } from 'vitest';
import bundled from '../../resources/catalogue/integrations.json';
import { IntegrationCatalogueSchema } from './integration-catalogue';
import { copiedFields, integrationFields, setupOf } from './integration-fields';
import { credentialShape, setupSteps } from './integration-setup';
import { KODA_OAUTH_REDIRECTS } from './oauth';
import { isOpenableExternalUrl } from './security/external-url';

const { entries } = IntegrationCatalogueSchema.parse(bundled);
const methods = entries.flatMap(({ id, auth }) => auth.map((method) => ({ id, method })));
const method = (id: string, type: string) => {
  const found = methods.find((row) => row.id === id && row.method.type === type);
  if (!found) throw new Error(`no ${type} at ${id}`);
  return found.method;
};

describe('L16 §5.1.1: setting an app up at its service', () => {
  it('opens only pages over HTTPS, and a placeholder names a field of the method', () => {
    for (const { id, method } of methods)
      for (const { page } of setupSteps(id, method) ?? []) {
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
      .filter(({ id, method }) => integrationFields(id, method).length && !setupSteps(id, method))
      .map(({ id, method }) => `${id}:${method.type}`);
    expect([...new Set(without)].sort()).toEqual([
      'bitbucket:byo-oauth',
      'datadog:token',
      'github:device',
      'gitlab:device',
      'intercom:byo-oauth',
      'intercom:token',
      'mongodb:connection-string',
      'postgres:connection-string',
      'redis:connection-string',
      'shopify:token',
      'trello:authorize-token',
    ]);
  });

  it('fills the app of Slack in from the manifest of the catalogue', () => {
    for (const type of ['token', 'byo-oauth']) {
      const [step] = setupSteps('slack', method('slack', type)) ?? [];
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
    expect(setupOf('whatsapp', method('whatsapp', 'token')).takesCopied).toBeUndefined();
  });

  it('copies the addresses that Koda answers at, and localhost for Microsoft', () => {
    const copied = (id: string) =>
      (setupSteps(id, method(id, 'byo-oauth')) ?? [])
        .flatMap(({ copy }) => [...(copy ?? [])])
        .filter((value) => value.startsWith('http'));
    for (const id of ['dropbox', 'asana', 'hubspot', 'zoom'])
      expect(copied(id)).toEqual([...KODA_OAUTH_REDIRECTS]);
    expect(copied('microsoft')).toEqual(['http://localhost/oauth/callback']);
    expect(method('microsoft', 'byo-oauth')).toMatchObject({ redirectHost: 'localhost' });
  });

  it('names the scopes that the catalogue asks for, where the person picks them', () => {
    for (const id of ['dropbox', 'zoom']) {
      const auth = method(id, 'byo-oauth');
      const last = setupSteps(id, auth)?.at(-1);
      expect(last?.copy, id).toEqual('scopes' in auth && auth.scopes);
    }
  });

  it('asks for the secret of a Google app, which its token endpoint needs', () => {
    for (const id of ['gmail', 'google-calendar', 'google-drive', 'youtube'])
      expect(
        integrationFields(id, method(id, 'byo-oauth')).map(({ name }) => name),
        id,
      ).toEqual(['clientId', 'clientSecret']);
  });
});
