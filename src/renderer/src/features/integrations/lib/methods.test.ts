import { expect, it } from 'vitest';
import type { AccountView, CatalogueItem, ConnectMethod } from '@/services/integrations';
import { closedReason, defaultMethod, startsAtOnce, usableMethods } from './methods';

const field = { name: 'token', secret: true, required: true, label: { key: 'integrations.field' } };
const option = (type: ConnectMethod['type'], rest: Partial<ConnectMethod> = {}): ConnectMethod => ({
  type,
  available: true,
  ...rest,
});
const open = (one: ConnectMethod) => ({ option: one, enabled: true });
const closed = (one: ConnectMethod) => ({ option: { ...one, available: false }, enabled: false });
const account = (method: ConnectMethod['type']) => ({ method }) as AccountView;
const item = (rest: Partial<CatalogueItem> = {}) => ({ id: 'linear', ...rest }) as CatalogueItem;

it('L16 AC 41: lists only the ways that work, and the first of them asks for the least', () => {
  const app = option('byo-oauth', { fields: [field], last: true });
  const token = option('token', { fields: [field] });
  const signIn = option('oauth-mcp', { fields: [] });
  const cli = option('cli');
  const usable = usableMethods([closed(cli), open(app), open(token), open(signIn)]);
  expect(usable).toEqual([signIn, token, app]);
  expect(defaultMethod(usable)).toBe(signIn);
  expect(defaultMethod(usableMethods([closed(signIn), open(token)]))).toBe(token);
});

it('L16 AC 41: an account keeps its way in, and the one that the release checked comes next', () => {
  const token = option('token', { fields: [field], preferred: true });
  const signIn = option('oauth-mcp');
  const usable = usableMethods([open(signIn), open(token)]);
  expect(defaultMethod(usable)).toBe(token);
  expect(defaultMethod(usable, account('oauth-mcp'))).toBe(signIn);
  expect(defaultMethod(usable, account('device'))).toBe(token);
});

it('L16 AC 41: a closed way is explained only when it is the one that matters', () => {
  const reason = { key: 'integrations.registration_missing' };
  const oauth = option('oauth-pkce', { reason });
  const token = option('token');
  expect(closedReason([closed(oauth), open(token)])).toBeUndefined();
  expect(closedReason([closed(oauth)])).toEqual(reason);
  expect(closedReason([closed(oauth), open(token)], account('oauth-pkce'))).toEqual(reason);
  expect(closedReason([closed(oauth), open(token)], account('token'))).toBeUndefined();
  expect(closedReason([{ option: token, enabled: false }])).toEqual({
    key: 'integrations.core.unavailableMethod',
  });
});

it('L16 AC 42: one press is enough only where the dialog would ask for nothing', () => {
  const regions = [
    { id: 'us', label: 'US' },
    { id: 'eu', label: 'EU' },
  ];
  expect(startsAtOnce(item(), option('oauth-mcp'))).toBe(true);
  expect(startsAtOnce(item(), option('oauth-pkce', { fields: [] }))).toBe(true);
  expect(startsAtOnce(item(), option('token', { fields: [field] }))).toBe(false);
  expect(startsAtOnce(item(), option('cli'))).toBe(false);
  expect(startsAtOnce(item({ regions }), option('oauth-mcp'))).toBe(false);
  const one = regions.map((site) => (site.id === 'us' ? site : { ...site, mcp: false as const }));
  expect(startsAtOnce(item({ regions: one }), option('oauth-mcp'))).toBe(true);
  const eu = { method: 'oauth-mcp', region: 'eu' } as AccountView;
  expect(startsAtOnce(item({ regions }), option('oauth-mcp'), eu)).toBe(true);
});
