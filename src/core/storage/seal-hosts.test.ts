import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { hasTable } from './seal';
import { sealHosts } from './seal-hosts';

it('L24b AC 96: a host of an archive is not trusted, and has nothing of the other computer', () => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const { conn } = t.db;
  conn.pragma('foreign_keys = OFF');
  const has = (table: string) => hasTable(conn, table);
  conn.exec(`
    insert into hosts (id, name, kind, namespace, created_at, updated_at)
      values ('hst_local', 'other', 'local', '01J00000000000000000000001', 0, 0);
    insert into hosts (id, name, kind, address, namespace, transport, host_key_alg,
        host_key_sha256, host_key_confirmed_at, agent_forwarding, mode, autonomy,
        autonomy_ack_version, autonomy_device_path, boot_service, core_state, core_version,
        proxy_command_sha256, password_secret, env, platform, last_seen_at, created_at, updated_at)
      values ('hst_1', 'mini', 'ssh', 'mini.test', '01J00000000000000000000002', 'system-ssh',
        'ssh-ed25519', 'SHA256:abc', 5, 1, 'remote-core', 'on', 1, 1, 'installed', 'installed',
        '1.0.0', '${'a'.repeat(64)}', 'sec_1',
        '[{"key":"A","value":"1"},{"key":"B","secretRef":"secret://sec_1"}]', 'posix', 9, 0, 0);
    insert into host_sync (host_id) values ('hst_1');
    insert into host_forwards (id, host_id, remote_port, local_port, created_by, created_at)
      values ('pfw_1', 'hst_1', 3000, 3000, 'local-desktop', 0);
    insert into host_installs (install_id, automation_id, host_id, rev_wanted, resume_after,
        updated_at) values ('01J', 'aut_1', 'hst_1', 1, 0, 0);
    insert into sessions (id, conversation_id, opened_reason, seed, sync_state, host_id, created_at)
      values ('ses_1', 'cnv_1', 'new', 'empty', 'live', 'hst_1', 0),
             ('ses_2', 'cnv_2', 'new', 'empty', null, null, 0);
  `);

  expect(sealHosts(conn, has, () => '01J00000000000000000000003')).toEqual([
    { kind: 'hosts', id: 'hst_1', labelKey: 'storage.import.host_untrusted' },
  ]);
  expect(conn.prepare('select * from hosts').all()).toEqual([
    expect.objectContaining({
      id: 'hst_1',
      address: 'mini.test',
      mode: 'remote-core',
      namespace: '01J00000000000000000000003',
      // Only to say in the dialog that it was trusted on another computer.
      host_key_sha256: 'SHA256:abc',
      host_key_confirmed_at: null,
      proxy_command_sha256: null,
      transport: 'ssh2',
      agent_forwarding: 0,
      link_block: 'needs_user',
      autonomy: 'off',
      autonomy_ack_version: null,
      autonomy_device_path: 0,
      boot_service: 'none',
      core_state: 'none',
      core_version: null,
      password_secret: null,
      env: '[{"key":"A","value":"1"}]',
      platform: null,
      last_seen_at: null,
    }),
  ]);
  for (const table of ['host_sync', 'host_forwards', 'host_installs'])
    expect(conn.prepare(`select count(*) from ${table}`).pluck().get()).toBe(0);
  expect(conn.prepare('select sync_state from sessions order by id').pluck().all()).toEqual([
    'detached',
    null,
  ]);
  expect(
    sealHosts(
      conn,
      () => false,
      () => '',
    ),
  ).toEqual([]);
});
