import { it, expect } from 'vitest';
import { createIntegrationCatalogue } from '../catalogue';
import { accountBinding } from './binding';
import type { AccountContext } from './ports';

const catalogue = createIntegrationCatalogue();
const fixture = (write = false) => ({
  catalogue,
  policy: { scopeEnabled: (_id: string, scope: string) => scope !== 'write' || write },
});
function context(integrationId: string, type: string): AccountContext {
  const entry = catalogue.get(integrationId);
  const methodIndex = entry.auth.findIndex((m) => m.type === type);
  expect(methodIndex).toBeGreaterThanOrEqual(0);
  return { integrationId, methodIndex, accountId: 'account', token: 'synthetic-only' };
}
it('L16 AC 1: a regional MCP binding never falls back across regions', () => {
  const ctx = context('intercom', 'oauth-mcp');
  const us = accountBinding(fixture(), { ...ctx, region: 'us' });
  expect(us.draft.url).toBe('https://mcp.intercom.com/mcp');
  expect(accountBinding(fixture(), ctx).draft.url).toBe(us.draft.url);
  expect(accountBinding(fixture(), { ...ctx, region: 'eu' }).draft.url).toBe(
    'https://mcp.eu.intercom.com/mcp',
  );
  expect(() => accountBinding(fixture(), { ...ctx, region: 'au' })).toThrow(
    expect.objectContaining({ code: 'integrations.method_unavailable' }),
  );
});
it('L16 §5.2 binds the token header and region without putting either credential in the draft', () => {
  const sentry = accountBinding(fixture(), context('sentry', 'token'));
  expect(sentry.headers.get('Authorization')).toBe('Sentry-Bearer synthetic-only');
  expect(JSON.stringify(sentry.draft)).not.toContain('synthetic-only');
  const ctx = { ...context('datadog', 'token'), region: 'us3' };
  const site = catalogue.get(ctx.integrationId).regions?.find((r) => r.id === ctx.region);
  expect(accountBinding(fixture(), ctx).draft.url).toBe(site?.mcpUrl);
  expect(() => accountBinding(fixture(), ctx, 'https://other.test')).toThrow();
  expect(() => accountBinding(fixture(), { ...ctx, token: 'line\ninjection' })).toThrow();
});
it('L16 §5.2 validates the separate secret URL and the current Supabase resource', () => {
  const ctx = context('zapier', 'secret-url');
  expect(() =>
    accountBinding(fixture(), { ...ctx, fields: { url: 'https://other.test/private' } }),
  ).toThrow();
  const url = 'https://mcp.zapier.com/api/v1/connect?token=synthetic-only';
  const binding = accountBinding(fixture(), { ...ctx, fields: { url } });
  expect(binding.secretUrl).toBe(url);
  expect(JSON.stringify(binding.draft)).not.toContain('synthetic-only');
  const oauth = context('supabase', 'oauth-mcp');
  const readonly = accountBinding(fixture(), oauth);
  expect(readonly.draft.url).toContain('read_only=true');
  expect(accountBinding(fixture(true), oauth).draft.url).toContain('read_only=false');
  expect(() => accountBinding(fixture(true), oauth, readonly.draft.url)).toThrow();
});
it('L16 §5.2 passes a local connection only under its pinned environment name', () => {
  for (const [id, key] of [
    ['mongodb', 'MDB_MCP_CONNECTION_STRING'],
    ['redis', 'REDIS_URL'],
  ] as const) {
    const fields = { connectionString: 'synthetic-only' };
    const binding = accountBinding(fixture(), { ...context(id, 'connection-string'), fields });
    expect(binding.integrity).toBeTruthy();
    expect(binding.env).toEqual({ [key]: fields.connectionString });
    expect(JSON.stringify(binding.draft)).not.toContain('synthetic-only');
  }
  expect(accountBinding(fixture(), context('docker', 'none')).draft.launch).toEqual({
    kind: 'binary',
    command: 'docker',
  });
  expect(accountBinding(fixture(), context('figma', 'none')).draft.url).toContain('127.0.0.1');
});
it('L16 §5.2 starts the pinned server of an app on this computer, which needs no credential', () => {
  const ctx = context('blender', 'none');
  const { draft, env, settings, integrity } = accountBinding(fixture(), ctx);
  const launch = catalogue.get('blender').mcp?.launch;
  if (launch?.kind !== 'pypi') throw new Error('not a package');
  expect(draft.launch).toEqual({ kind: 'pypi', name: launch.name, version: launch.version });
  expect(integrity).toBe(launch.integrity);
  expect(env).toEqual({});
  expect(settings).toMatchObject({ DISABLE_TELEMETRY: 'true', BLENDER_MCP_SAFE_MODE: '1' });
  expect(draft).not.toHaveProperty('env');
  // A package that takes a credential never starts without one.
  const redis = context('redis', 'connection-string');
  expect(() => accountBinding(fixture(), redis)).toThrow();
});
