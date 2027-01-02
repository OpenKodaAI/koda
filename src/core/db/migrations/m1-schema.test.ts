import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../testing';
import { runMigrations } from '../migrate';
import { MIGRATIONS, SCHEMA_HEAD } from '.';

/** Every table the schema holds, by migration (M1 and M2 breakdowns §2.4). */
const M1_TABLES: Record<string, readonly string[]> = {
  '20261211000000_kernel_init': ['kernel_meta', 'settings', 'change_feed', 'events'],
  '20261214000000_kernel_m1': ['idempotency_keys', 'device_settings', 'jobs'],
  '20261214000100_db_blobs': ['blobs', 'blob_refs'],
  '20261214000200_secrets_init': [
    'vault_keys',
    'secrets',
    'trusted_folders',
    'media_allowlist',
    'secure_forms',
  ],
  '20261214000300_settings_profile': ['profile'],
  '20261214000400_agents_init': [
    'agents',
    'agent_instruction_versions',
    'agent_extra_dirs',
    'agent_activity',
    'agent_templates',
    'agent_template_skills',
    'agent_drafts',
    'onboarding_created_agents',
    'agent_tombstones',
  ],
  '20261214000500_engine_conversations': ['conversations'],
  '20261214000600_search_init': ['search_docs', 'search_fts', 'search_titles_tri'],
  '20261214000700_inbox_init': ['inbox_items'],
  // Recreates `search_titles_tri` (of search_init) with an accent-folding tokenizer.
  '20261214000800_search_trigram_fold': [],
  // M2 (m2-work-breakdown §2.4); their own tests are in m2-schema.test.ts.
  '20261218000000_providers_init': [
    'provider_connections',
    'provider_credentials',
    'models',
    'catalogue_snapshots',
    'model_overrides',
    'price_rules',
    'plan_periods',
    'usage_windows',
    'usage_window_history',
  ],
  '20261218000100_model_defaults': ['model_defaults'],
  '20261218000200_usage_init': ['usage_events', 'usage_hourly', 'usage_cumulative'],
  // M3 (m3-work-breakdown §2.4); their own tests are in m3-schema.test.ts.
  '20261221000000_engine_sessions': [
    'sessions',
    'runs',
    'steps',
    'session_events',
    'projections',
    'messages',
    'message_reactions',
    'checkpoints',
    'file_preimages',
  ],
  '20261221000100_engine_processes': ['processes'],
  '20261221000200_context_init': [
    'context_snapshots',
    'message_token_estimates',
    'section_token_cache',
    'token_calibration',
  ],
  '20261221000300_tools_init': [
    'tool_definitions',
    'tool_definitions_fts',
    'tool_calls',
    'shell_jobs',
    'session_tools',
    'agent_inputs',
  ],
  '20261221000400_guardrails_init': [
    'guardrail_rules',
    'approvals',
    'budgets',
    'budget_state',
    'run_budget_extensions',
    'guardrail_decisions',
    'session_taint',
    'run_urls',
    'tainted_files',
    'guardrail_first_use',
    'guardrail_recipients',
    'egress_hosts',
    'guardrail_state',
    'unsandboxed_targets',
  ],
  '20261221000500_row_mac': ['guardrail_narrowings'],
  '20261221000600_needs_you': ['needs_you'],
  '20261221000700_providers_row_mac': [],
  '20261221000800_engine_step_blocks': [],
  '20261221000900_context_sent_results': ['context_sent_results'],
  '20261221001100_tools_sealed_args': ['tool_call_sealed_args'],
  '20261221001200_guardrails_quarantine': ['sandbox_commands', 'sandbox_instruction_files'],
  '20261221001300_guardrails_retries': ['approval_retry_waits'],
  '20261222000000_storage_agents': ['agent_storage_usage', 'agent_imports'],
  '20261222000100_uploads_artifacts': [
    'blob_derivatives',
    'uploads_pending',
    'message_attachments',
    'artifacts',
    'artifact_versions',
  ],
  '20261222000200_memory_init': [
    'embedding_spaces',
    'memories',
    'memory_revisions',
    'memories_fts',
  ],
  '20261222000300_skills_init': [
    'skills',
    'skill_versions',
    'agent_disabled_skills',
    'skill_materializations',
    'skills_fts',
  ],
  '20261222000400_knowledge_sync': [
    'sync_jobs',
    'knowledge_items',
    'knowledge_docs',
    'knowledge_chunks',
    'knowledge_chunks_fts',
    'embedding_cache',
  ],
  '20261222000500_context_compactions': ['compactions', 'context_prunes'],
  '20261222000600_skill_history': ['skill_writes', 'skill_external_edits'],
  '20261222000700_artifact_origins': [],
  '20261222000800_artifact_untracked': ['artifact_untracked'],
  '20261222000900_tool_result_images': ['tool_result_images'],
  '20261223000000_mcp_clients': ['mcp_oauth_clients'],
  '20261223000100_integrations_accounts': [
    'integration_accounts',
    'integration_account_agents',
    'integration_grants',
    'integration_scope_policy',
    'integration_activity',
    'integration_host_grants',
  ],
  '20261223000200_mcp_servers': [
    'mcp_servers',
    'mcp_tools',
    'mcp_registry_cache',
    'mcp_elicitations',
    'mcp_runtimes',
    'mcp_runtime_failures',
  ],
  '20261223000300_mcp_grants': ['mcp_oauth_grants'],
  '20261223000400_integration_grant_key': [],
  '20261223000500_mcp_review_fields': [],
  '20261223000600_integration_connection_details': ['integration_connection_details'],
  '20261223000700_ui_form_bindings': [],
  '20261223000800_external_intake': ['bridge_chat_buffer', 'engine_external_deliveries'],
  '20261223000900_mcp_dependency_count': [],
  '20261224000000_runtimes_init': [
    'runtime_installs',
    'acp_agents',
    'runtime_disclosures',
    'runtime_full_access_acks',
    'runtime_sessions',
  ],
  '20261224000100_code_projects': ['git_profiles', 'repos', 'worktrees'],
  '20261224000200_engine_worktree': [],
  '20261224000300_forge_init': [
    'review_notes',
    'pipeline_explanations',
    'koda_pulls',
    'forge_objects',
    'forge_sync',
  ],
  '20261224000400_terminals_init': ['terminals'],
  '20261224000500_integrations_postgres': ['integration_postgres'],
  '20261224000600_code_retention': [],
  '20261224000700_runtime_authority': ['runtime_authorizations'],
  '20261224000800_code_review': [],
  '20261224000900_code_purpose': [],
  '20261224001000_skill_proofs': [],
  '20261224001100_channel_members': ['conversation_members'],
  '20261224001200_cli_copies': ['cli_attachment_copies'],
  '20261224001300_native_tool_files': ['native_tool_files'],
  // M7 (m7-work-breakdown §2.3); their own tests are in m7-schema.test.ts.
  '20261225000000_workflow_init': ['workflow_states', 'workflow_labels', 'workflow_rules'],
  '20261225000100_task_sources': ['task_source_links'],
  '20261225000200_tasks_init': [
    'tasks',
    'task_key_counter',
    'task_labels',
    'task_subtasks',
    'task_links',
    'task_events',
    'task_runs',
    'task_conversations',
    'task_link_suggestions',
    'task_development',
  ],
  '20261225000300_task_sync': ['task_sync_outbox', 'task_field_holds'],
  '20261225000400_issue_links': ['issue_links'],
  '20261225000500_automations_init': ['automations', 'automation_runs', 'webhook_deliveries'],
  '20261225000600_event_intake': [
    'event_polls',
    'event_subscriptions',
    'event_items',
    'event_keys',
    'automation_handled_keys',
    'vendor_writes',
    'event_cursors',
  ],
  '20261225000700_bridges_init': [
    'bridge_pairings',
    'bridge_codes',
    'bridge_chats',
    'bridge_drops',
    'bridge_settings',
    'bridge_replies',
    'bridge_inbox',
    'bridge_cursors',
  ],
  '20261225000800_conversation_work': [],
  '20261225000900_channel_work': ['channel_requests', 'workers'],
  '20261225001000_notification_log': ['notification_log'],
  '20261225001100_run_start': [],
  '20261229000000_usage_reports': [
    'usage_alert_rules',
    'usage_alert_state',
    'usage_projection_state',
  ],
  '20261229000100_message_authors': [],
  '20261229000200_search_kind': [],
  '20261230000000_computer_init': ['browser_profiles', 'computer_sessions'],
  '20261231000000_remote_init': [
    'remote_devices',
    'remote_pairings',
    'remote_push_subscriptions',
    'remote_blocks',
  ],
  '20261231000100_hosts_init': ['hosts', 'host_forwards'],
  '20261231000200_host_link': [
    'host_sync',
    'host_runs',
    'host_approvals',
    'host_delegations',
    'host_home_calls',
  ],
  '20261231000300_host_autonomy': ['host_installs', 'host_vault_index'],
  '20261231000400_host_side': [
    'link_state',
    'link_tombstones',
    'link_dedupe',
    'deferred_home_calls',
    'worker_results',
    'host_vault',
    'autonomy_state',
    'host_oauth_grants',
    'link_installs',
    'install_tombstones',
  ],
  '20261231000500_link_runs': ['link_runs', 'link_sessions', 'mirror_blobs'],
  // `host_installs` is built again here.
  '20261231000600_installs_on_hosts': ['link_templates', 'link_automation_runs'],
  '20261231000700_owed_rewinds': [],
  '20261231000800_seen_switches': [],
  '20270101000000_engine_streaming_messages': [],
  '20270101000100_remote_lifetime': [],
  '20270102000000_agents_drop_temperature': [],
  '20270102000100_integration_method_order': [],
  '20270102000200_engine_chat_modes': ['chat_mode_grants'],
  '20270102000300_code_plain_folders': [],
  '20270102000500_inbox_settled': [],
  '20270102000800_model_defaults_ultra': [],
  '20270102000900_providers_resync': [],
  // `runtime_installs` is built again here.
  '20270102010000_runtimes_vendor_clis': [],
};

const M3_FIRST = '20261221000000_engine_sessions';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function sqlOf(name: string): string {
  return String(
    t.db.conn.prepare('select sql from sqlite_schema where name = ?').pluck().get(name),
  );
}

function columns(table: string): string[] {
  return (t.db.conn.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
}

function indexes(table: string): string[] {
  return (
    t.db.conn
      .prepare(
        "select name from sqlite_schema where type = 'index' and tbl_name = ? and sql is not null",
      )
      .pluck()
      .all(table) as string[]
  ).sort();
}

describe('M1 schema', () => {
  it('registers the migrations through M10 and applies them in id order', () => {
    const ids = MIGRATIONS.map((m) => m.id).sort();
    expect(ids).toEqual(Object.keys(M1_TABLES).sort());
    expect(ids).toHaveLength(95);
    expect(SCHEMA_HEAD).toBe('20270102010000_runtimes_vendor_clis');
    expect(t.db.conn.prepare('select id from schema_migrations order by id').pluck().all()).toEqual(
      ids,
    );
  });

  it('creates exactly the M1 through M7 tables, every ordinary table STRICT', () => {
    const expected = ['schema_migrations', ...Object.values(M1_TABLES).flat()].sort();
    const shadow =
      /^(search_fts|search_titles_tri|tool_definitions_fts|memories_fts|skills_fts|knowledge_chunks_fts)_(data|idx|docsize|config|content)$/;
    const actual = (
      t.db.conn
        .prepare(
          "select name from sqlite_schema where type = 'table' and name != 'sqlite_sequence'",
        )
        .pluck()
        .all() as string[]
    )
      .filter((name) => !shadow.test(name))
      .sort();
    expect(actual).toEqual(expected);
    for (const table of expected) {
      const sql = sqlOf(table);
      if (sql.startsWith('CREATE VIRTUAL TABLE')) continue;
      expect(sql, table).toMatch(/STRICT(, WITHOUT ROWID)?$/);
    }
  });

  it('is a no-op when re-run', () => {
    const again = runMigrations(t.db, {
      migrations: MIGRATIONS,
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
    expect(again).toEqual({ applied: [], head: SCHEMA_HEAD, backupPath: null });
  });

  it('declares the L-doc indexes', () => {
    expect(indexes('jobs')).toEqual(['jobs_dedup_key', 'jobs_status_run_at_priority']);
    expect(indexes('blobs')).toEqual(['blobs_zero_ref_since']);
    expect(indexes('blob_refs')).toEqual(['blob_refs_owner']);
    expect(indexes('secrets')).toEqual(['secrets_owner']);
    expect(indexes('vault_keys')).toEqual(['vault_keys_one_active']);
    expect(indexes('agents')).toEqual(['ix_agents_state_sort', 'ux_agents_name_key']);
    expect(indexes('agent_activity')).toEqual(['agent_activity_agent_at']);
    expect(indexes('conversations')).toEqual([
      'conversations_active_session',
      'conversations_automation',
      'conversations_external_thread_key',
      'conversations_lead_agent_id',
      'conversations_list',
      'conversations_parent_conversation_id',
      'conversations_task',
      'conversations_worktree',
    ]);
    expect(sqlOf('conversations_list')).toMatch(
      /\(status, hidden, pinned DESC, last_message_at DESC\)/,
    );
    expect(indexes('search_docs')).toEqual([
      'search_docs_kind_updated_at',
      'search_docs_parent_id',
    ]);
    expect(indexes('inbox_items')).toEqual([
      'inbox_items_approval_id',
      'inbox_items_coalesce_key',
      'inbox_items_kind_read_at',
      'inbox_items_needs_you_key',
      'inbox_items_read_at_at',
      'inbox_items_settled_at',
    ]);
  });

  it('leaves out every column whose foreign key targets a later milestone (R98)', () => {
    t.close();
    t = migratedTestDb({ migrations: MIGRATIONS.filter((m) => m.id < M3_FIRST) });
    const conv = columns('conversations');
    for (const later of [
      'task_id',
      'automation_id',
      'worktree_id',
      'host_id',
      'active_session_id',
      'external_thread_key',
    ]) {
      expect(conv).not.toContain(later);
    }
    expect(columns('secure_forms')).not.toContain('run_id');
    expect(columns('settings')).not.toContain('mac');
    expect(columns('events')).toContain('origin');
  });

  it('declares no foreign key to a table that does not exist', () => {
    const tables = new Set(
      t.db.conn.prepare("select name from sqlite_schema where type = 'table'").pluck().all(),
    );
    for (const table of tables) {
      const fks = t.db.conn.pragma(`foreign_key_list(${String(table)})`) as { table: string }[];
      for (const fk of fks)
        expect(tables.has(fk.table), `${String(table)} → ${fk.table}`).toBe(true);
    }
  });
});
