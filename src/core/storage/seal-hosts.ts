import type Database from 'better-sqlite3';
import type { ImportReport } from '@koda/contracts/entities/storage';

/**
 * The hosts of an imported archive (L02 §5.10, L24b §5.3 item 7). An archive is untrusted input, and
 * every trust decision about a host is a column of its row. Whether a key fits, a command may run or
 * an agent may be forwarded is asked again on this computer. A restore keeps all of it.
 */

type Item = ImportReport['disabled'][number];

/** What this computer knows about the hosts of the archive and the work on them. */
const TABLES = [
  'host_installs',
  'host_home_calls',
  'host_delegations',
  'host_approvals',
  'host_runs',
  'host_vault_index',
  'host_sync',
  'host_forwards',
] as const;

export function sealHosts(
  conn: Database.Database,
  has: (table: string) => boolean,
  /** 26 characters, another one for each host. */
  namespace: () => string,
): Item[] {
  if (!has('hosts')) return [];
  for (const table of TABLES) if (has(table)) conn.prepare(`delete from ${table}`).run();
  // What ran there stays readable. Nothing will ever continue it.
  conn.exec("update sessions set sync_state = 'detached' where sync_state is not null");

  // The secrets of the archive are gone, so a variable that names one is as well.
  const reset = conn.prepare(
    `update hosts set
       namespace = ?, host_key_confirmed_at = null, proxy_command_sha256 = null,
       transport = 'ssh2', agent_forwarding = 0, link_block = 'needs_user',
       autonomy = 'off', autonomy_ack_version = null, autonomy_acked_at = null,
       autonomy_device_path = 0, autonomy_envelope_pct = 20, boot_service = 'none', managed_runtimes = '{}',
       core_state = 'none', core_version = null, core_link_token_secret = null,
       key_passphrase_secret = null, password_secret = null,
       env = (select json_group_array(json(value)) from json_each(hosts.env)
               where json_extract(value, '$.secretRef') is null),
       capabilities = null, probed_at = null, platform = null, last_seen_at = null,
       last_error = null, cleanup_pending = 0, abandoned_at = null
     where id = ?`,
  );
  const ids = conn.prepare("select id from hosts where kind = 'ssh' order by id").pluck();
  const hosts = ids.all() as string[];
  for (const id of hosts) reset.run(namespace(), id);
  // This computer is another one now. The Core makes the row again when it starts.
  conn.prepare("delete from hosts where kind = 'local'").run();
  return hosts.map((id) => ({
    kind: 'hosts',
    id: id.slice(0, 256),
    labelKey: 'storage.import.host_untrusted',
  }));
}
