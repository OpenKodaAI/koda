import { expect, it } from 'vitest';
import { createIntegrationCatalogue } from '../../integrations';
import { recorded, vendor, vendorIo } from '../../../../test/fixtures/mcp-oauth/recorded';
import { discover } from './discovery';

const catalogue = createIntegrationCatalogue({ cliAvailable: async () => false });
function issuerOf(id: string) {
  const method = catalogue.get(id).auth.find((m) => m.type === 'oauth-mcp');
  return method?.type === 'oauth-mcp' ? method.issuer : undefined;
}
/** The regions of one catalogue entry have documents of their own. */
const entries = new Map([
  ['datadog-us1', 'datadog'],
  ['datadog-us3', 'datadog'],
  ['datadog-eu1', 'datadog'],
  ['pagerduty-us', 'pagerduty'],
]);
const known = new Set(catalogue.entries().map((entry) => entry.id));
const mcp = Object.keys(recorded).map((id) => {
  const entry = entries.get(id) ?? id;
  return { id, issuer: known.has(entry) ? issuerOf(entry) : undefined };
});

it.each(mcp)('L15 AC 44: the recorded documents of $id pass discovery', async ({ id, issuer }) => {
  const { url, documents } = vendor(id);
  const found = await discover(vendorIo(id), url, [], issuer);
  expect(found.resource).toBe(new URL(url).href);
  const protectedResource = Object.entries(documents).find(([at]) =>
    at.includes('/oauth-protected-resource'),
  )?.[1];
  // The value of `resource` is the vendor's own name for its server, as the SDK of MCP sends it.
  expect(found.indicator).toBe(new URL((protectedResource as { resource: string }).resource).href);
});
it.each([
  ['linear', 'read write'],
  ['notion', 'default'],
  ['airtable', 'data.records:read'],
  ['stripe', 'mcp'],
  ['clickup', 'read write'],
  ['jira', 'offline_access'],
  ['cloudflare', 'user:read account:read offline_access'],
  ['hugging-face', 'read-mcp'],
])('L15 AC 44: %s is asked for what it says it offers', async (id, scope) => {
  const { url } = vendor(id);
  expect((await discover(vendorIo(id), url, [], undefined)).scope).toContain(scope);
});
it('L15 AC 44: a server that names no scope gets none', async () => {
  for (const id of ['datadog-us1', 'hubspot'])
    expect((await discover(vendorIo(id), vendor(id).url, [], undefined)).scope).toBe('');
});
it('L15 AC 44: what Koda needs is asked for alone, with the right to renew', async () => {
  const { url } = vendor('jira');
  const found = await discover(vendorIo('jira'), url, ['read:me', 'unknown'], undefined);
  expect(found.scope).toBe('read:me offline_access');
});
