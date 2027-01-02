import { onTestFinished, expect, it } from 'vitest';
import { MIGRATIONS } from '../db';
import { migratedTestDb } from '../db/testing';
import { EXPORT_EMPTIED_TABLES, tablesOf } from './export';

/** What an export does with each table since M7 (L02 §5.10): a new table states its choice here. */
const SINCE_M7: Record<string, 'kept' | 'emptied'> = {
  workflow_states: 'kept',
  workflow_labels: 'kept',
  workflow_rules: 'kept',
  task_source_links: 'kept',
  tasks: 'kept',
  task_key_counter: 'kept',
  task_labels: 'kept',
  task_subtasks: 'kept',
  task_links: 'kept',
  task_events: 'kept',
  task_runs: 'kept',
  task_conversations: 'kept',
  task_link_suggestions: 'kept',
  task_development: 'kept',
  task_sync_outbox: 'kept',
  task_field_holds: 'kept',
  issue_links: 'kept',
  automations: 'kept',
  automation_runs: 'kept',
  webhook_deliveries: 'kept',
  event_polls: 'kept',
  event_subscriptions: 'kept',
  event_items: 'kept',
  event_keys: 'kept',
  automation_handled_keys: 'kept',
  vendor_writes: 'kept',
  event_cursors: 'emptied',
  bridge_pairings: 'emptied',
  bridge_codes: 'emptied',
  bridge_chats: 'kept',
  bridge_drops: 'kept',
  bridge_settings: 'kept',
  bridge_replies: 'emptied',
  bridge_inbox: 'emptied',
  bridge_cursors: 'emptied',
  channel_requests: 'kept',
  workers: 'kept',
  notification_log: 'emptied',
  usage_alert_rules: 'kept',
  usage_alert_state: 'kept',
  usage_projection_state: 'kept',
  browser_profiles: 'kept',
  computer_sessions: 'kept',
  hosts: 'kept',
  host_forwards: 'kept',
  host_sync: 'kept',
  host_runs: 'kept',
  host_approvals: 'kept',
  host_delegations: 'kept',
  host_home_calls: 'kept',
  host_installs: 'kept',
  host_vault_index: 'kept',
  remote_devices: 'emptied',
  remote_pairings: 'emptied',
  remote_push_subscriptions: 'emptied',
  remote_blocks: 'emptied',
  link_state: 'emptied',
  link_tombstones: 'emptied',
  link_dedupe: 'emptied',
  deferred_home_calls: 'emptied',
  worker_results: 'emptied',
  host_vault: 'emptied',
  autonomy_state: 'emptied',
  link_templates: 'emptied',
  link_automation_runs: 'emptied',
  host_oauth_grants: 'emptied',
  link_installs: 'emptied',
  install_tombstones: 'emptied',
  link_runs: 'emptied',
  link_sessions: 'emptied',
  mirror_blobs: 'kept',
  // Signed: the other computer counts a row only after its owner looked (L03 §5.14, ADR 0208).
  chat_mode_grants: 'kept',
};

it('L02 §5.10: every table since M7 says whether an export keeps or empties it', () => {
  const at = (migrations: typeof MIGRATIONS) => {
    const t = migratedTestDb({ migrations });
    onTestFinished(() => t.close());
    return tablesOf(t.db.conn);
  };
  const before = new Set(at(MIGRATIONS.filter((m) => m.id < '20261225')));
  const added = at(MIGRATIONS).filter((name) => !before.has(name));
  expect(added.sort()).toEqual(Object.keys(SINCE_M7).sort());
  const emptied = new Set<string>(EXPORT_EMPTIED_TABLES);
  for (const name of added)
    expect(emptied.has(name) ? 'emptied' : 'kept', name).toBe(SINCE_M7[name]);
});
