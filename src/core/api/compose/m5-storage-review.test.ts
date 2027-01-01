import { expect, it } from 'vitest';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { transientContent } from './restore';

it('L02 AC 22, L15 AC 4: a staged server cannot start under imported consent', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  h.enabled(id);
  h.db.conn
    .prepare(
      `update mcp_servers set auto_accept_tool_changes=1,run_install_scripts=1,oauth_allowed_origins_json='["https://example.test"]'`,
    )
    .run();
  h.db.write((tx) => transientContent.sanitize(tx.conn));
  expect(
    h.db.conn
      .prepare(
        'select enabled,consented_hash,run_install_scripts,auto_accept_tool_changes,oauth_allowed_origins_json from mcp_servers',
      )
      .get(),
  ).toEqual({
    enabled: 0,
    consented_hash: null,
    run_install_scripts: 0,
    auto_accept_tool_changes: 0,
    oauth_allowed_origins_json: '[]',
  });
  await expect(h.m.start({ id }, desktop)).rejects.toMatchObject({ code: 'mcp.consent_required' });
  expect(h.peers).toHaveLength(0);
});

it('L02 AC 22: detached account reset breaks both sides of OAuth ownership and removes host copies', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const c = h.db.conn;
  h.db.write(() =>
    c.exec(`
 INSERT INTO mcp_oauth_clients(id,issuer,method,client_id,redirect_uris_json,created_at)
 VALUES('oac_a','https://example.test','cimd','public','[]',0);
 INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,client_id,grant_id,allow_on_hosts,connected_at)
 VALUES('acc_a','github','one','User','test','oauth-mcp','oac_a',NULL,1,0);
 INSERT INTO mcp_oauth_grants(id,integration_account_id,client_id,resource,issuer,access_token_ref,token_type,status,updated_at)
 VALUES('ogr_a','acc_a','oac_a','https://example.test/mcp','https://example.test','secret://sec_test','Bearer','valid',0);
 UPDATE integration_accounts SET grant_id='ogr_a' WHERE id='acc_a';
 INSERT INTO integration_host_grants(id,account_id,integration_id,account_label,host_id,kind,vault_ref,revocation,status,created_at,updated_at)
 VALUES('ihg_a','acc_a','github','user','hst_a','copy','test','none','active',0,0);
 INSERT INTO integration_connection_details VALUES('acc_a',0,'{"key":"secret://sec_test"}');
 `),
  );
  h.db.write((tx) => transientContent.sanitize(tx.conn));
  expect(c.pragma('foreign_key_check')).toEqual([]);
  expect(
    c.prepare('select status,allow_on_hosts,grant_id,client_id from integration_accounts').get(),
  ).toEqual({ status: 'expired', allow_on_hosts: 0, grant_id: null, client_id: null });
  for (const table of [
    'mcp_oauth_clients',
    'mcp_oauth_grants',
    'integration_connection_details',
    'integration_host_grants',
  ]) {
    expect(
      c
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
    ).toBe(0);
  }
});

it('L02 AC 22: a malformed lock pin cannot replace an existing review', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = await h.setup();
  const other = 'blb_' + 'a'.repeat(64);
  h.db.conn
    .prepare("insert into blobs(id,size_bytes,mime,created_at) values(?,3,'text/plain',0)")
    .run(other);
  h.db.conn.prepare('update mcp_servers set lock_blob_id=?,lock_hash=?').run(other, 'b'.repeat(64));
  expect(() => h.db.write((tx) => transientContent.sanitize(tx.conn))).toThrow(
    'mcp.invalid_config',
  );
  expect(
    h.db.conn.prepare('select id from mcp_servers where consented_hash is not null').pluck().get(),
  ).toBe(id);
});

it('L02 AC 22: private URL and header slots survive without their source bindings', async ({
  onTestFinished,
}) => {
  const h = await harness();
  onTestFinished(h.cleanup);
  const id = h.ids.next('mcp');
  const ref = 'secret://' + h.ids.next('sec');
  h.db.conn
    .prepare(
      `insert into mcp_servers(id,name,transport,url,url_ref,headers_json,auth_kind,enabled,config_hash,consented_hash,created_at,updated_at)
 values(?,'remote','http','https://example.test',?,?,'headers',1,printf('%064x',0),printf('%064x',0),0,0)`,
    )
    .run(id, ref, JSON.stringify([{ name: 'Authorization', ref }]));
  h.db.write((tx) => transientContent.sanitize(tx.conn));
  expect(
    h.db.conn.prepare('select url_ref,url_missing,headers_json,enabled from mcp_servers').get(),
  ).toEqual({
    url_ref: null,
    url_missing: 1,
    headers_json: JSON.stringify([{ name: 'Authorization', ref: null }]),
    enabled: 0,
  });
  await expect(h.m.start({ id }, desktop)).rejects.toMatchObject({ code: 'mcp.consent_required' });
});

it.each(['../foreign', '@scope/../../redirect'])(
  'L02 AC 22: rejects an unsafe imported package selector %s without touching disk',
  async (name) => {
    const h = await harness();
    try {
      const id = await h.setup();
      h.db.conn
        .prepare(
          "UPDATE mcp_servers SET launch_kind='npm',command=NULL,package_name=?,package_version='1.0.0' WHERE id=?",
        )
        .run(name, id);
      expect(() => h.db.write((tx) => transientContent.sanitize(tx.conn))).toThrow(
        'mcp.invalid_config',
      );
      expect(h.peers).toHaveLength(0);
    } finally {
      await h.cleanup();
    }
  },
);
