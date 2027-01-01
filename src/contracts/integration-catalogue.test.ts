import { describe, expect, it } from 'vitest';
import { IntegrationCatalogueSchema, IntegrationEntrySchema } from './integration-catalogue';

const base = {
  id: 'service',
  name: 'Service',
  brand: 'brand',
  category: 'code',
  kind: 'remote-mcp',
  description: 'Fixture',
  mcp: { url: 'https://service.example.test/mcp' },
  auth: [{ type: 'oauth-mcp' }],
  identity: 'ask',
  scopes: [],
  multiAccount: true,
  delivery: 'm5',
};
describe('bundled integration authorities', () => {
  it('restricts local system targets and carries header slots and companion preview flags', () => {
    const system = (name: string) => ({
      ...base,
      kind: 'local-mcp',
      multiAccount: false,
      mcp: { launch: { kind: 'system', name, args: ['mcp', 'gateway', 'run'] } },
    });
    expect(IntegrationEntrySchema.safeParse(system('docker')).success).toBe(true);
    expect(IntegrationEntrySchema.safeParse(system('other')).success).toBe(false);
    const extra = (key: string) => ({
      ...base,
      auth: [
        { type: 'token', header: 'X-Primary', prefix: '', extraHeaders: { [key]: 'secondary' } },
      ],
      toolPolicy: [
        {
          match: 'post',
          suppressPreview: { arg: 'links', value: false, also: [{ arg: 'media', value: false }] },
        },
      ],
    });
    expect(IntegrationEntrySchema.safeParse(extra('X-App')).success).toBe(true);
    expect(IntegrationEntrySchema.safeParse(extra('X-App: bad')).success).toBe(false);
    expect(IntegrationEntrySchema.safeParse(extra('authorization')).success).toBe(false);
    expect(IntegrationEntrySchema.safeParse(extra('X-PRIMARY')).success).toBe(false);
  });
  it('confines path credentials to the Telegram bridge', () => {
    const method = { type: 'token', transport: 'telegram-path' };
    const bot = {
      ...base,
      id: 'telegram',
      kind: 'bridge',
      connector: 'telegram',
      auth: [method],
      mcp: undefined,
      native: { apiHosts: ['api.telegram.org'], tools: [] },
    };
    expect(IntegrationEntrySchema.safeParse(bot).success).toBe(true);
    for (const variation of [
      { ...base, auth: [method] },
      { ...bot, id: 'other' },
      { ...bot, connector: 'discord' },
      { ...bot, auth: [{ ...method, header: 'Authorization', prefix: '' }] },
    ]) {
      expect(IntegrationEntrySchema.safeParse(variation).success).toBe(false);
    }
  });
  it('validates one stable key per entry and refuses arbitrary configuration fields', () => {
    const doc = { version: 1, entries: [base] };
    expect(IntegrationCatalogueSchema.safeParse(doc).success).toBe(true);
    expect(IntegrationCatalogueSchema.safeParse({ ...doc, entries: [base, base] }).success).toBe(
      false,
    );
    expect(IntegrationEntrySchema.safeParse({ ...base, credentials: [] }).success).toBe(false);
    expect(
      IntegrationEntrySchema.safeParse({
        ...base,
        auth: [{ type: 'token', header: 'Authorization', prefix: 'Bearer ', value: 'unexpected' }],
      }).success,
    ).toBe(false);
  });
  it('separates loopback, native, link and public MCP targets', () => {
    const mcp = { url: 'http://127.0.0.1:3845/mcp' };
    expect(IntegrationEntrySchema.safeParse({ ...base, mcp }).success).toBe(false);
    const local = { ...base, mcp, kind: 'local-mcp', multiAccount: false };
    expect(IntegrationEntrySchema.safeParse(local).success).toBe(true);
    expect(
      IntegrationEntrySchema.safeParse({
        ...local,
        mcp: { url: 'http://localhost.other.test/mcp' },
      }).success,
    ).toBe(false);
    expect(IntegrationEntrySchema.safeParse({ ...base, kind: 'native' }).success).toBe(false);
    expect(
      IntegrationEntrySchema.safeParse({
        ...base,
        kind: 'link',
        link: { target: 'automations.webhookTrigger' },
      }).success,
    ).toBe(false);
  });
  it('refuses missing tool scopes, duplicate grants and unknown risk labels', () => {
    const scope = {
      id: 'files',
      label: 'Files',
      description: 'Files',
      access: 'read',
      defaultEnabled: true,
      tools: ['list'],
    };
    const tool = { name: 'list', scope: 'files', classes: ['read'] };
    const native = { apiHosts: ['api.example.test'], tools: [tool] };
    const entry = { ...base, kind: 'native', mcp: undefined, connector: 'google', native };
    expect(IntegrationEntrySchema.safeParse(entry).success).toBe(false);
    expect(IntegrationEntrySchema.safeParse({ ...entry, scopes: [scope, scope] }).success).toBe(
      false,
    );
    expect(IntegrationEntrySchema.safeParse({ ...entry, scopes: [scope] }).success).toBe(true);
    expect(
      IntegrationEntrySchema.safeParse({
        ...entry,
        scopes: [scope],
        native: { ...native, tools: [{ ...tool, classes: ['low'] }] },
      }).success,
    ).toBe(false);
  });
});
