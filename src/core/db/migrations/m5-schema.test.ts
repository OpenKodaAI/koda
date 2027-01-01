import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../testing';
import { runMigrations } from '../migrate';
import { MIGRATIONS, type Migration } from '.';

const older = MIGRATIONS.filter((m) => m.id < '20261223');
const additions = MIGRATIONS.filter((m) => m.id.startsWith('20261223'));
let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb({ migrations: older });
});
afterEach(() => t.close());

function upgrade(migrations: readonly Migration[] = [...older, ...additions]) {
  return runMigrations(t.db, {
    migrations,
    appVersion: 'test',
    clock: t.clock,
    logger: t.logger,
    backupDir: t.dir,
    dbFile: t.file,
  });
}
function exec(sql: string) {
  t.db.write((tx) => {
    tx.conn.exec(sql);
  });
}
function scalar(sql: string) {
  return t.db.conn.prepare(sql).pluck().get();
}

const accounts = `
 INSERT INTO integration_accounts (id, integration_id, external_id, name, handle, auth_method, is_default, connected_at)
 VALUES ('acc_a','linear','one','First','first','oauth-mcp',1,1),
        ('acc_b','linear','two','Second','second','oauth-mcp',0,2);`;
const client = `
 INSERT INTO mcp_oauth_clients (id,issuer,method,client_id,bound_origin,redirect_uris_json,created_at)
 VALUES ('oac_a','https://auth.test','dcr','public','https://mcp.test','[]',1);`;
const grant = `
 INSERT INTO mcp_oauth_grants (id,integration_account_id,client_id,resource,issuer,access_token_ref,token_type,status,updated_at)
 VALUES ('ogr_a','acc_a','oac_a','https://mcp.test','https://auth.test','secret://sec_01J0000000000000000000000A','Bearer','valid',1);`;
const server = `
 INSERT INTO mcp_servers(id,name,transport,url,config_hash,created_at,updated_at)
 VALUES ('mcp_a','tools','http','https://mcp.test','${'a'.repeat(64)}',1,1);`;

describe('M4 to M5 account and MCP ownership', () => {
  it('preserves an existing session, replays without changes and backs up only once', () => {
    const { sessionId } = seedSession(t.db, t.ids);
    expect(additions).toHaveLength(10);
    expect(upgrade()).toMatchObject({
      applied: additions.map((m) => m.id),
      backupPath: expect.any(String),
    });
    expect(upgrade()).toMatchObject({ applied: [], backupPath: null });
    expect(scalar('SELECT id FROM sessions')).toBe(sessionId);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
  it('keeps only reference mappings with an account across upgrades and deletion', () => {
    upgrade();
    exec(accounts);
    const insert = t.db.conn.prepare(
      "INSERT INTO integration_connection_details VALUES ('acc_a', ?, ?)",
    );
    expect(() => insert.run(-1, '{}')).toThrow();
    for (const bad of [
      '[]',
      '{"token":false}',
      '{"token":"inline"}',
      '{"a":"secret://sec_1","a":"secret://sec_2"}',
    ]) {
      expect(() => insert.run(0, bad)).toThrow();
    }
    insert.run(1, '{"token":"secret://sec_ref"}');
    const invalid = `UPDATE integration_connection_details SET fields_json='{"token":null}'`;
    expect(() => exec(invalid)).toThrow();
    expect(scalar('SELECT method_index FROM integration_connection_details')).toBe(1);
    exec("DELETE FROM integration_accounts WHERE id='acc_a'");
    expect(scalar('SELECT count(*) FROM integration_connection_details')).toBe(0);
  });
  it('keeps group messages unique within a chat and expires context with its account', () => {
    upgrade();
    exec(accounts);
    const add = (chat: string) =>
      exec(`INSERT INTO bridge_chat_buffer VALUES ('acc_a','${chat}','1','sender','A','Text',1)`);
    add('one');
    add('two');
    expect(() => add('one')).toThrow();
    exec("DELETE FROM integration_accounts WHERE id='acc_a'");
    expect(scalar('SELECT count(*) FROM bridge_chat_buffer')).toBe(0);
  });
  it('uses each intermediate schema as a valid restart point', () => {
    for (const [index, m] of additions.entries()) {
      expect(upgrade([...older, ...additions.slice(0, index + 1)]).applied).toEqual([m.id]);
      expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
    }
    expect(additions.length).toBeGreaterThan(0);
  });
  it('rolls back one failed migration and retries from its predecessor', () => {
    const stop = additions.findIndex((m) => m.id === '20261223000400_integration_grant_key');
    const last = additions[stop];
    if (!last) throw new Error('missing grant migration');
    const failed = { ...last, sql: last.sql + '\nSELECT * FROM missing_table;' };
    expect(() => upgrade([...older, ...additions.slice(0, stop), failed])).toThrow();
    expect(scalar("SELECT count(*) FROM sqlite_schema WHERE name='integration_grant_key'")).toBe(0);
    expect(
      scalar(
        "SELECT count(*) FROM pragma_table_xinfo('integration_grants') WHERE name='grant_key'",
      ),
    ).toBe(0);
    expect(upgrade().applied).toEqual(additions.slice(stop).map((m) => m.id));
  });
  it('keeps missing URLs disabled and binds endpoint metadata by vault reference only', () => {
    upgrade();
    exec(server + client);
    exec('UPDATE mcp_servers SET url_missing=1, consented_hash=config_hash');
    expect(() => exec('UPDATE mcp_servers SET enabled=1')).toThrow();
    expect(() => exec("UPDATE mcp_servers SET url_ref='secret://sec_missing'")).toThrow();
    exec('UPDATE mcp_servers SET url_missing=0, enabled=1');
    exec(
      "INSERT INTO mcp_oauth_grants(id,server_id,client_id,resource,issuer,access_token_ref,token_type,status,updated_at) VALUES('ogr_a','mcp_a','oac_a','https://mcp.test','https://auth.test','secret://sec_access','Bearer','valid',0)",
    );
    expect(scalar('SELECT endpoint_metadata_ref FROM mcp_oauth_grants')).toBeNull();
    expect(() =>
      exec("UPDATE mcp_oauth_grants SET endpoint_metadata_ref='https://invalid.test'"),
    ).toThrow();
    exec("UPDATE mcp_oauth_grants SET endpoint_metadata_ref='secret://sec_metadata'");
  });
  it('preserves reviewed rows and validates UI object and estimate on upgrade', () => {
    upgrade([...older, ...additions.filter((m) => m.id < '20261223000500_mcp_review_fields')]);
    exec(server);
    exec(`INSERT INTO mcp_tools(server_id,name,exposed_name,input_schema_json,def_hash,state,risk_json,seen_at)
    VALUES('mcp_a','ping','mcp__tools__ping','{}',lower(hex(zeroblob(32))),'pending','[]',0)`);
    upgrade();
    expect(scalar('SELECT token_estimate FROM mcp_tools')).toBe(0);
    expect(() => exec("UPDATE mcp_tools SET ui_json='[]'")).toThrow();
    expect(() => exec('UPDATE mcp_tools SET token_estimate=-1')).toThrow();
  });
  it('L15 §5.2: upgrades old approvals without inventing a count or permitting it on unrelated launches', () => {
    upgrade(MIGRATIONS.filter((m) => m.id < '20261223000900_mcp_dependency_count'));
    exec(server);
    exec('UPDATE mcp_servers SET consented_hash=config_hash,enabled=1');
    upgrade();
    expect(scalar('SELECT lock_dependency_count FROM mcp_servers')).toBeNull();
    expect(scalar('SELECT enabled AND consented_hash=config_hash FROM mcp_servers')).toBe(1);
    const setCount = (n: number) => exec('UPDATE mcp_servers SET lock_dependency_count=' + n);
    expect(() => setCount(0)).toThrow();
    exec(
      "UPDATE mcp_servers SET transport='stdio',url=NULL,launch_kind='npm',enabled=0,consented_hash=NULL",
    );
    expect(() => setCount(1)).toThrow();
    exec('UPDATE mcp_servers SET lock_hash=lower(hex(zeroblob(32)))');
    expect(() => setCount(-1)).toThrow();
    setCount(0);
    expect(scalar('SELECT lock_dependency_count FROM mcp_servers')).toBe(0);
    expect(() => exec("UPDATE mcp_servers SET launch_kind='binary'")).toThrow();
  });
  it('allows one scoped name, limits configuration fields and prevents accidental enablement', () => {
    upgrade();
    exec(server);
    expect(scalar('SELECT enabled FROM mcp_servers')).toBe(0);
    expect(() => exec(server.replace('mcp_a', 'mcp_b'))).toThrow(/UNIQUE/);
    for (const set of [
      "args_json='{}'",
      "env_json='bad'",
      'sandbox=2',
      'idle_stop_ms=200',
      'call_timeout_ms=1',
      'enabled=1',
      "scope_id='agt_x'",
      'concurrency=33',
      "origin='integration'",
    ]) {
      expect(() => exec('UPDATE mcp_servers SET ' + set)).toThrow();
    }
    exec('UPDATE mcp_servers SET consented_hash=config_hash,enabled=1');
    expect(() => exec('UPDATE mcp_servers SET config_hash=lower(hex(zeroblob(32)))')).toThrow();
  });
  it('keeps identity and default indexes independent and applies signed grant defaults', () => {
    const { agentId } = seedSession(t.db, t.ids);
    upgrade();
    exec(accounts);
    expect(() => exec('UPDATE integration_accounts SET is_default=1')).toThrow(/UNIQUE/);
    expect(() => exec("UPDATE integration_accounts SET external_id='one'")).toThrow(/UNIQUE/);
    exec(
      `INSERT INTO integration_grants(integration_id,agent_id,updated_at) VALUES('linear','${agentId}',1)`,
    );
    expect(
      t.db.conn.prepare('SELECT access,ask_first,reply_in_place,mac FROM integration_grants').get(),
    ).toEqual({ access: 'off', ask_first: 1, reply_in_place: 0, mac: 'unsigned' });
    expect(() => exec('UPDATE integration_grants SET ask_first=2')).toThrow();
  });
  it('binds both directions of an account grant and retains a shared registration', () => {
    upgrade();
    exec(accounts + client + server);
    expect(() => exec(client.replace('oac_a', 'oac_b'))).toThrow(/UNIQUE/);
    expect(() => exec(grant.replace("'acc_a'", 'NULL'))).toThrow();
    expect(() =>
      exec(
        grant
          .replace('integration_account_id', 'server_id,integration_account_id')
          .replace("'acc_a'", "'mcp_a','acc_a'"),
      ),
    ).toThrow();
    expect(() =>
      exec(grant.replace('secret://sec_01J0000000000000000000000A', 'invalid')),
    ).toThrow();
    exec(
      grant + "UPDATE integration_accounts SET grant_id='ogr_a',client_id='oac_a' WHERE id='acc_a'",
    );
    expect(() =>
      exec("UPDATE integration_accounts SET grant_id='ogr_a',client_id='oac_a' WHERE id='acc_b'"),
    ).toThrow();
    expect(() => exec(grant.replace('ogr_a', 'ogr_b'))).toThrow();
    exec("DELETE FROM integration_accounts WHERE id='acc_a'");
    expect(scalar('SELECT count(*) FROM mcp_oauth_grants')).toBe(0);
    expect(scalar('SELECT count(*) FROM mcp_oauth_clients')).toBe(1);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
  it('keeps outstanding host revocations across disconnect, with the old display label', () => {
    upgrade();
    exec(
      accounts +
        `INSERT INTO integration_host_grants
   (id,account_id,integration_id,account_label,host_id,kind,vault_ref,revocation,status,created_at,updated_at)
   VALUES ('ihg_a','acc_a','linear','First','hst_a','copy','vault_a','none','active',1,1);`,
    );
    expect(() => exec("DELETE FROM integration_accounts WHERE id='acc_a'")).toThrow();
    exec(
      "UPDATE integration_host_grants SET status='revoke_owed'; DELETE FROM integration_accounts WHERE id='acc_a'",
    );
    expect(
      t.db.conn
        .prepare('SELECT account_id,status,account_label FROM integration_host_grants')
        .get(),
    ).toEqual({ account_id: null, status: 'revoke_owed', account_label: 'First' });
  });
});
