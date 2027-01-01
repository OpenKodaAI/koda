import type { Integration, IntegrationAccount } from '@/domain';
import { accountSummaryFixture } from '../../../../../../test/fixtures/integration-catalogue/account-summary';
import {
  addAccount,
  grantAgent,
  reconnectAccount,
  removeAccount,
  revokeAgent,
  rowAction,
  setAccountAgents,
  setDefaultAccount,
  summarize,
} from './accounts';

const account = (id: string, extra: Partial<IntegrationAccount> = {}): IntegrationAccount => ({
  id,
  name: id,
  handle: `${id}@acme.dev`,
  status: 'connected',
  connectedAt: '2026-11-01T10:00:00.000Z',
  agentIds: [],
  isDefault: false,
  ...extra,
});

const integration = (accounts: IntegrationAccount[] = []): Integration =>
  summarize({
    id: 'github',
    name: 'GitHub',
    brand: 'github',
    category: 'code',
    description: '',
    accounts,
    status: 'available',
    scopes: [],
    agentIds: [],
  });

const ids = (item: Integration) => item.accounts.map((a) => a.id);
const defaultId = (item: Integration) => item.accounts.find((a) => a.isDefault)?.id;

describe('summarize', () => {
  it('L16 AC 2: summarize matches the Core list for the same GitHub accounts', () => {
    const { accounts, expected } = accountSummaryFixture('rune', 'nova');
    expect(integration(accounts)).toMatchObject(expected);
  });

  it('promotes the oldest healthy account even when rows arrived newest first', () => {
    const accounts = [
      account('new'),
      account('oldest', { connectedAt: '2026-09-01T10:00:00.000Z', status: 'expired' }),
      account('healthy', { connectedAt: '2026-10-01T10:00:00.000Z' }),
    ];
    const item = integration(accounts);
    expect(ids(item)).toEqual(['healthy', 'oldest', 'new']);
    expect(item.connectedAt).toBe(accounts[1]?.connectedAt);
    expect(accounts.every((a) => !a.isDefault)).toBe(true);
  });
  it('is available with no accounts', () => {
    expect(integration()).toMatchObject({ status: 'available', account: undefined, agentIds: [] });
  });

  it('puts the default first and names it as the account', () => {
    const item = integration([
      account('work', { agentIds: ['nova'] }),
      account('home', { isDefault: true, name: 'Maya', agentIds: ['nova', 'rune'] }),
    ]);
    expect(ids(item)).toEqual(['home', 'work']);
    expect(item.account).toBe('Maya · home@acme.dev');
    expect(item.agentIds).toEqual(['nova', 'rune']);
    expect(item.status).toBe('connected');
  });

  it('needs attention when any account is expired', () => {
    const item = integration([
      account('a', { isDefault: true }),
      account('b', { status: 'expired' }),
    ]);
    expect(item.status).toBe('needs-attention');
  });

  it('picks a healthy default when none is marked', () => {
    const item = integration([account('a', { status: 'expired' }), account('b')]);
    expect(defaultId(item)).toBe('b');
  });

  it('keeps the earliest connection date', () => {
    const item = integration([
      account('a', { connectedAt: '2026-12-01T00:00:00.000Z' }),
      account('b', { connectedAt: '2026-10-01T00:00:00.000Z' }),
    ]);
    expect(item.connectedAt).toBe('2026-10-01T00:00:00.000Z');
  });
});

describe('adding and removing accounts', () => {
  it('makes the first account the default', () => {
    const item = addAccount(integration(), account('a'));
    expect(defaultId(item)).toBe('a');
    expect(item.status).toBe('connected');
  });

  it('adds later accounts without taking the default', () => {
    const item = addAccount(addAccount(integration(), account('a')), account('b'));
    expect(ids(item)).toEqual(['a', 'b']);
    expect(defaultId(item)).toBe('a');
  });

  it('lets a new account take the default when asked', () => {
    const item = addAccount(integration([account('a')]), account('b', { isDefault: true }));
    expect(defaultId(item)).toBe('b');
    expect(item.accounts.filter((a) => a.isDefault)).toHaveLength(1);
  });

  it('hands the default to the next account when the default is removed', () => {
    const item = removeAccount(integration([account('a', { isDefault: true }), account('b')]), 'a');
    expect(ids(item)).toEqual(['b']);
    expect(defaultId(item)).toBe('b');
  });

  it('becomes available when the last account is removed', () => {
    const item = removeAccount(integration([account('a', { agentIds: ['nova'] })]), 'a');
    expect(item).toMatchObject({ status: 'available', accounts: [], agentIds: [] });
  });
});

describe('default, reconnect and agents', () => {
  it('moves the default', () => {
    const item = setDefaultAccount(integration([account('a'), account('b')]), 'b');
    expect(defaultId(item)).toBe('b');
    expect(ids(item)[0]).toBe('b');
  });

  it('ignores an unknown account', () => {
    const before = integration([account('a')]);
    expect(setDefaultAccount(before, 'nope')).toBe(before);
  });

  it('reconnects an expired account', () => {
    const item = reconnectAccount(
      integration([account('a', { status: 'expired' })]),
      'a',
      '2026-12-10T00:00:00.000Z',
    );
    expect(item.accounts[0]).toMatchObject({
      status: 'connected',
      connectedAt: '2026-12-10T00:00:00.000Z',
    });
    expect(item.status).toBe('connected');
  });

  it('sets agents per account and unions them in the summary', () => {
    let item = integration([account('a', { isDefault: true }), account('b')]);
    item = setAccountAgents(item, 'a', ['nova', 'nova']);
    item = setAccountAgents(item, 'b', ['rune']);
    expect(item.accounts.map((a) => a.agentIds)).toEqual([['nova'], ['rune']]);
    expect(item.agentIds).toEqual(['nova', 'rune']);
  });

  it('grants through the default account and revokes from every account', () => {
    let item = integration([
      account('a', { isDefault: true }),
      account('b', { agentIds: ['echo'] }),
    ]);
    item = grantAgent(item, 'nova');
    expect(item.accounts[0]!.agentIds).toEqual(['nova']);
    expect(grantAgent(item, 'echo')).toBe(item);
    item = revokeAgent(item, 'echo');
    expect(item.agentIds).toEqual(['nova']);
  });
});

describe('rowAction', () => {
  it('asks to connect, reconnect or shows the account count', () => {
    expect(rowAction(integration())).toEqual({ kind: 'connect' });
    expect(rowAction(integration([account('a'), account('b', { status: 'error' })]))).toEqual({
      kind: 'reconnect',
      accountId: 'b',
    });
    expect(rowAction(integration([account('a'), account('b')]))).toEqual({
      kind: 'connected',
      accounts: 2,
    });
  });
});
