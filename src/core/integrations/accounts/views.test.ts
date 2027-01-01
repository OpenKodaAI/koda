import { expect, it, vi } from 'vitest';
import { timed } from '../../../../test/fixtures/m5-workload';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { seedToolRun } from '../../db/testing';
import { createIntegrationCatalogue } from '../catalogue';
import { scopeCommands } from '../policy/scopes';
import { fixture } from './fixture';

function setup() {
  const { deps, accounts } = fixture();
  const github = deps.catalogue.get('github');
  const entries = Array.from({ length: 100 }, (_, i) => {
    const id = i ? 'fixture-' + i : github.id;
    return { ...github, id, evidence: 'integrations/' + id + '.md' };
  });
  deps.catalogue = createIntegrationCatalogue({ source: { version: 1, entries } });
  const policy = scopeCommands({ ...deps, bus: deps.domainBus, view: accounts.view });
  deps.policy.scopeEnabled = vi.fn(policy.scopeEnabled);
  return { accounts, deps, entries };
}

function populate() {
  const { accounts, deps, entries } = setup();
  const agents = [seedToolRun(f.t).agentId, seedToolRun(f.t).agentId].sort();
  const hosts = [f.t.ids.next('hst'), f.t.ids.next('hst')];
  f.t.db.write(({ conn }) => {
    const add = conn.prepare(`INSERT INTO integration_accounts
       (id,integration_id,external_id,name,handle,is_default,connected_at,auth_method,
        status,secret_ref,api_secret_ref,api_scopes,allow_on_hosts)
       VALUES(?,?,?,?,?,?,?,'token',?,'secret://sec_private','secret://sec_api','one two',1)`);
    const link = conn.prepare(
      'INSERT INTO integration_account_agents(account_id,agent_id) VALUES(?,?)',
    );
    const grant = conn.prepare(`INSERT INTO integration_host_grants
      (id,account_id,integration_id,account_label,host_id,kind,vault_ref,revocation,status,created_at,updated_at)
      VALUES(?,?,?,'Ada',?,'copy','private-vault-ref','none','active',0,0)`);
    const scope = conn.prepare('INSERT INTO integration_scope_policy VALUES(?,?,?)');
    for (const entry of entries) {
      for (const s of entry.scopes) scope.run(entry.id, s.id, Number(!s.defaultEnabled));
      for (let i = 0; i < 2; i++) {
        const id = f.t.ids.next('acc');
        add.run(id, entry.id, id, i ? 'Grace' : 'Ada', '@team', i, i, i ? 'connected' : 'expired');
        for (const agent of agents.toReversed()) link.run(id, agent);
        for (const host of hosts) grant.run(f.t.ids.next('ihg'), id, entry.id, host);
      }
    }
  });
  return { accounts, deps, agents, hosts, entries };
}

it.runIf(process.env['KODA_INTEGRATION_BENCH'] === 'local')(
  'L16 §8 measures 100 entries, 200 accounts, 400 links and 400 host grants',
  async ({ annotate }) => {
    const { accounts } = populate();
    const list = await timed(() => accounts.list({}, caller));
    expect((await accounts.list({}, caller)).flatMap((item) => item.accounts)).toHaveLength(200);
    await annotate(JSON.stringify({ list }));
  },
);

it('L16 AC 1 and L16 AC 2 project 100 entries, 200 accounts and scope policy in one read', async () => {
  const { accounts, deps, agents, hosts, entries } = populate();
  const resolve = vi.spyOn(deps.secrets.store, 'resolve');
  const prepare = vi.spyOn(f.t.db.conn, 'prepare');
  const result = await accounts.list({}, caller);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(deps.policy.scopeEnabled).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toMatch(/secret:\/\/|private-vault-ref/);
  expect(result.map((r) => r.id)).toEqual(entries.map((r) => r.id));
  for (const row of result) {
    expect(row).toMatchObject({
      status: 'needs-attention',
      account: 'Grace · @team',
      agentIds: agents,
      connectedAt: '1970-01-01T00:00:00.000Z',
      accounts: [
        { name: 'Grace', isDefault: true },
        { name: 'Ada', isDefault: false },
      ],
    });
    for (const account of row.accounts) {
      expect(account).toMatchObject({
        agentIds: agents,
        apiCredentialSet: true,
        apiScopes: ['one', 'two'],
      });
      expect(account.grantsOnHosts?.map((g) => g.hostId).sort()).toEqual(hosts);
    }
    for (const s of row.scopes) expect(s.granted).toBe(deps.policy.scopeEnabled(row.id, s.id));
  }
});

it('L16 AC 2 shows fresh overrides without accounts, ignoring unknown scopes and honoring defaults', async () => {
  const { accounts, entries } = setup();
  const scope = entries[0]!.scopes[0]!;
  const list = async () => (await accounts.list({}, caller))[0]!;
  expect((await list()).scopes[0]?.granted).toBe(scope.defaultEnabled);
  const add = f.t.db.conn.prepare("INSERT INTO integration_scope_policy VALUES('github',?,?)");
  add.run('unknown', 1);
  add.run(scope.id, Number(!scope.defaultEnabled));
  const row = await list();
  expect(row).toMatchObject({ accounts: [], status: 'available', agentIds: [] });
  expect(row.scopes).toHaveLength(entries[0]!.scopes.length);
  expect(row.scopes[0]?.granted).toBe(!scope.defaultEnabled);
});

it('L16 AC 2 keeps unlinked accounts and excludes detached grants from summaries', async () => {
  const { accounts } = setup();
  const id = f.t.ids.next('acc');
  f.t.db.write(({ conn }) => {
    conn
      .prepare(
        `INSERT INTO integration_accounts
       (id,integration_id,external_id,name,handle,connected_at,auth_method)
       VALUES(?,'github','user','Ada','@ada',0,'token')`,
      )
      .run(id);
    conn
      .prepare(
        `INSERT INTO integration_host_grants
       (id,account_id,integration_id,account_label,host_id,kind,vault_ref,revocation,status,created_at,updated_at)
       VALUES(?,NULL,'github','Former',?,'copy','detached','none','revoke_owed',0,0)`,
      )
      .run(f.t.ids.next('ihg'), f.t.ids.next('hst'));
  });
  expect((await accounts.list({}, caller))[0]).toMatchObject({
    account: 'Ada · @ada',
    agentIds: [],
    accounts: [{ id, agentIds: [], grantsOnHosts: [], apiCredentialSet: false }],
  });
});
