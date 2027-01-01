import { expect, it } from 'vitest';
import {
  checkIntegrations,
  baseline,
  releaseChoice,
  releaseCatalogue,
  renderIssue,
} from '../../../scripts/check-integrations-report.ts';
import {
  createIntegrationCatalogue,
  reviewRegistration,
} from '../../../src/core/integrations/catalogue';
import { IntegrationAccountViewSchema } from '../../../src/contracts/entities/integrations';

it('L16 AC 14 checks all 39 vendor records offline without claiming an authenticated smoke', async () => {
  const result = await checkIntegrations(baseline);
  expect(result.entries).toHaveLength(39);
  expect(result.failures).toEqual([]);
  expect(
    result.entries
      .filter((r) => r.required)
      .map((r) => r.id)
      .sort(),
  ).toEqual(['github', 'gitlab', 'hugging-face', 'linear', 'notion', 'sentry']);
  expect(renderIssue(result)).toBeUndefined();
});
it('L16 AC 14 fails closed on lost registration, altered issuer, missing Bearer header and inaccessible probes', async () => {
  const result = await checkIntegrations(async (url) => {
    const r = structuredClone(await baseline(url));
    if (url.startsWith('https://api.github.com/')) throw new Error('private response');
    if (url.includes('mcp.linear.app')) delete r.fields?.registration_endpoint;
    if (url.includes('mcp.notion.com') && r.fields?.issuer)
      r.fields.issuer = 'https://invalid.test';
    if (url.includes('huggingface.co')) delete r.fields?.bearer_methods_supported;
    return r;
  });
  expect(result.failures.map((f) => f.id).sort()).toEqual([
    'github',
    'hugging-face',
    'linear',
    'notion',
  ]);
  expect(renderIssue(result)).toContain('linear');
  expect(JSON.stringify(result)).not.toMatch(/private response|invalid.test/);
  expect(releaseChoice([false, true, true])).toEqual({ verification: 'verified', index: 1 });
  expect(releaseChoice([false, false])).toEqual({ verification: 'failed' });
});
it('L16 AC 17 maps lost DCR on an existing grant to account error and manual MCP recovery', async () => {
  const entry = createIntegrationCatalogue().get('linear');
  const account = IntegrationAccountViewSchema.parse({
    id: 'acc_01J0000000000000000000000A',
    name: 'Example',
    handle: '@test',
    isDefault: true,
    status: 'connected',
    connectedAt: '2026-01-01T00:00:00.000Z',
    agentIds: [],
    method: 'oauth-mcp',
    allowOnHosts: false,
    apiCredentialSet: false,
    apiScopes: [],
  });
  const meta = structuredClone(
    (await baseline('https://mcp.linear.app/.well-known/oauth-authorization-server')).fields,
  );
  expect(reviewRegistration(entry, account, 'dcr', meta).account).toEqual(account);
  delete meta?.registration_endpoint;
  expect(reviewRegistration(entry, account, 'dcr', meta)).toMatchObject({
    account: { status: 'error', statusReason: { key: 'integrations.vendor_auth_changed' } },
    action: 'add-mcp-server',
  });
});

it('L16 AC 14 proposes only independently supported release choices and preserves method order', async () => {
  const report = await checkIntegrations(async (url) => {
    const r = await baseline(url);
    if (url.includes('mcp.linear.app/.well-known/oauth-authorization-server'))
      delete r.fields?.registration_endpoint;
    if (url.includes('mcp.notion.com/.well-known/oauth-authorization-server'))
      delete r.fields?.registration_endpoint;
    return r;
  });
  expect(report.entries.find((r) => r.id === 'linear')?.publicPath).toEqual({
    verification: 'verified',
    index: 1,
  });
  expect(report.entries.find((r) => r.id === 'notion')?.publicPath).toEqual({
    verification: 'failed',
  });
  expect(report.entries.find((r) => r.id === 'docker')?.publicPath).toEqual({
    verification: 'unverified',
  });
  const source = releaseCatalogue(report);
  const current = createIntegrationCatalogue();
  const reviewed = createIntegrationCatalogue({ source });
  expect(reviewed.entries().map((item) => item.id)).toEqual(
    current.entries().map((item) => item.id),
  );
  for (const item of reviewed.entries()) expect(item.auth).toEqual(current.get(item.id).auth);
  expect(reviewed.get('linear')).toMatchObject({ verification: 'verified', verifiedMethod: 1 });
  expect(reviewed.get('notion').verification).toBe('failed');
  expect(reviewed.get('notion')).not.toHaveProperty('verifiedMethod');
  expect(reviewed.get('webhook')).toEqual(current.get('webhook'));
  expect(reviewed.get('docker').verification).toBe('unverified');
  expect(createIntegrationCatalogue().get('linear')).toEqual(current.get('linear'));
});
