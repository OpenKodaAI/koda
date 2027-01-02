import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../testing';
import { M10_ROWS } from './m10-rows-fixture';
import { M7_ROWS } from './m7-rows-fixture';

/**
 * R98 (L02 §5.4): open the M1–M6 schema with `foreign_keys = ON` and insert one minimal row into
 * every table. A `REFERENCES` clause naming a missing table makes every write to its table fail,
 * so this catches a column pulled forward from a later milestone.
 */
const ROWS: Record<string, string> = {
  kernel_meta: `insert into kernel_meta values ('test.key', '1', 0)`,
  settings: `insert into settings (key, value, updated_at, updated_by) values ('appearance.theme', '"dark"', 0, 'local-desktop')`,
  change_feed: `insert into change_feed (topic, op, at) values ('agents', 'invalidate', 0)`,
  events: `insert into events (id, name, at, principal, origin) values ('evt_1', 'agent.created', 0, 'local-desktop', null)`,
  idempotency_keys: `insert into idempotency_keys values ('k', 'local-desktop', 'agents.create', 'h', '{}', 0)`,
  device_settings: `insert into device_settings values ('local-desktop', 'appearance.density', '"compact"', 0)`,
  jobs: `insert into jobs (id, kind, run_at, created_at, updated_at) values ('job_1', 'blobs.gc', 0, 0, 0)`,
  blobs: `insert into blobs (id, size_bytes, mime, created_at) values ('blb_1', 0, 'image/png', 0)`,
  blob_refs: `insert into blob_refs values ('blb_1', 'avatar', 'usr_local', 0)`,
  vault_keys: `insert into vault_keys (id, wrap_method, wrapped_key, check_value, created_at) values ('vk_1', 'safe-storage', x'00', x'00', 0)`,
  secrets: `insert into secrets (id, kind, label, key_id, nonce, ciphertext, created_at, updated_at) values ('sec_1', 'api-key', 'Key', 'vk_1', x'00', x'00', 0, 0)`,
  trusted_folders: `insert into trusted_folders (path, granted_at, granted_by) values ('/work', 0, 'local-desktop')`,
  media_allowlist: `insert into media_allowlist values ('img.example', 'user', null, 0)`,
  secure_forms: `insert into secure_forms (id, origin, purpose_key, fields, expires_at, created_at) values ('sfm_1', 'ui', 'k', '[]', 0, 0)`,
  profile: `insert into profile (name, created_at, updated_at) values ('Ada', 0, 0)`,
  agents: `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at) values ('agt_1', 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
  agent_instruction_versions: `insert into agent_instruction_versions values ('agt_1', 1, 'Write.', 'user', 0)`,
  agent_extra_dirs: `insert into agent_extra_dirs values ('agt_1', '/extra', 'write', 0)`,
  agent_activity: `insert into agent_activity (id, agent_id, at, kind, key) values ('evt_1', 'agt_1', 0, 'message', 'k')`,
  agent_templates: `insert into agent_templates (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, instructions, saved_at) values ('tpl_1', 'T', 't', 'Writer', 's', 'star', 'sky', 'Write.', 0)`,
  agent_template_skills: `insert into agent_template_skills (template_id, name, title, instructions) values ('tpl_1', 'skill', 'Skill', 'Do.')`,
  agent_drafts: `insert into agent_drafts values ('drf_1', 'window-1', 'identity', '{}', 0)`,
  onboarding_created_agents: `insert into onboarding_created_agents values ('idem-1', 'writer', 'agt_1')`,
  agent_tombstones: `insert into agent_tombstones values ('agt_0', 'Gone', '{}', 0)`,
  conversations: `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at) values ('cnv_1', 'dm', 'Ada', 'agt_1', 0, 0)`,
  cli_attachment_copies: `insert into cli_attachment_copies values ('/copy','/root','sealed')`,
  conversation_members: `insert into conversation_members values ('cnv_1','agt_1','lead',0,'created','system',0)`,
  search_docs: `insert into search_docs (kind, entity_id, title, body, keywords, updated_at) values ('agent', 'agt_1', 'Ada', '', 'Writer', 0)`,
  search_fts: `select 1 from search_fts where search_fts match 'ada'`,
  search_titles_tri: `select 1 from search_titles_tri where search_titles_tri match 'ada'`,
  inbox_items: `insert into inbox_items (id, kind, title_key, href, event_seq, at, created_at, agent_id, conversation_id) values ('inb_1', 'notice', 'k', '/', 1, 0, 0, 'agt_1', 'cnv_1')`,
  // M2 (L04 §2, L21 §2.1–§2.3).
  provider_connections: `insert into provider_connections (id, brand, name, created_at, updated_at) values ('prv_1', 'anthropic', 'Anthropic', 0, 0)`,
  provider_credentials: `insert into provider_credentials (id, connection_id, kind, label, created_at, updated_at) values ('crd_1', 'prv_1', 'api-key', 'Key', 0, 0)`,
  models: `insert into models (id, connection_id, slug, profile_json, profile_source, synced_at) values ('prv_1:m', 'prv_1', 'm', '{}', 'inferred', 0)`,
  catalogue_snapshots: `insert into catalogue_snapshots (source, fetched_at, sha256, body) values ('bundled', 0, 'h', x'00')`,
  model_overrides: `insert into model_overrides values ('anthropic/m', '{}', 0)`,
  price_rules: `insert into price_rules values ('prr_1', 'anthropic/m', 1, 0, 'models.dev', '{}', 0)`,
  plan_periods: `insert into plan_periods (credential_id, connection_id, valid_from) values ('crd_1', 'prv_1', 0)`,
  usage_windows: `insert into usage_windows (credential_id, window_key, label, source) values ('crd_1', 'credits', 'Credits', 'provider-api')`,
  usage_window_history: `insert into usage_window_history values ('crd_1', 'credits', 1, 0.5)`,
  model_defaults: `update model_defaults set chat_model_id = 'prv_1:m'`,
  usage_events: `insert into usage_events (id, at, started_at, idempotency_key, purpose, runtime, source, provider_brand, provider_label, model_id, model_slug, model_label, cost_source, status, local_bucket, local_weekday) values ('use_1', 0, 0, 'k', 'connection-test', 'native', 'api', 'anthropic', 'Anthropic', 'prv_1:m', 'm', 'M', 'none', 'ok', '2026-01-01T00', 3)`,
  usage_hourly: `insert into usage_hourly (local_bucket, source, purpose, local_weekday) values ('2026-01-01T00', 'api', 'connection-test', 3)`,
  usage_cumulative: `insert into usage_cumulative values ('codex', 't', 'm', '{}', 0)`,
  // M8 (L21 §2.4, §5.6).
  usage_alert_rules: `insert into usage_alert_rules (provider_id, updated_at) values ('prv_1', 0)`,
  usage_alert_state: `insert into usage_alert_state values ('prv_1', 'crd_1', '5h', 'open', 0)`,
  usage_projection_state: `insert into usage_projection_state (id, zone) values (1, 'UTC')`,
  // M3 (L06 §2, L07 §2, L08 §2, L09 §2, L03 §2, L25 §2.4).
  sessions: `insert into sessions (id, conversation_id, opened_reason, seed, created_at) values ('ses_1', 'cnv_1', 'new', 'empty', 0)`,
  runs: `insert into runs (id, session_id, conversation_id, agent_id, trigger, initiating_principal, queue_ord, runtime, model_id, provider_connection_id, effort, permission_mode, root_run_id, queued_at, updated_at) values ('run_1', 'ses_1', 'cnv_1', 'agt_1', 'user', 'local-desktop', 1, 'native', 'prv_1:m', 'prv_1', 'medium', 'ask', 'run_1', 0, 0)`,
  steps: `insert into steps (id, run_id, session_id, ord, kind, status, created_at) values ('stp_1', 'run_1', 'ses_1', 0, 'tool', 'pending', 0)`,
  session_events: `insert into session_events values ('ses_1', 1, 'session.opened', 1, 0, 'local-desktop', null, null, null, '{}')`,
  projections: `insert into projections values ('messages', 1, 0)`,
  messages: `insert into messages (id, conversation_id, session_id, ord, author_kind, status, blocks, first_seq, last_seq, created_at, updated_at) values ('msg_1', 'cnv_1', 'ses_1', 1, 'user', 'complete', '[]', 1, 1, 0, 0)`,
  message_reactions: `insert into message_reactions values ('msg_1', '+1', 'user', 0)`,
  checkpoints: `insert into checkpoints (id, session_id, run_id, kind, status, created_at) values ('chk_1', 'ses_1', 'run_1', 'preimage', 'ok', 0)`,
  file_preimages: `insert into file_preimages (checkpoint_id, path, blob_id) values ('chk_1', '/work/a.txt', 'blb_1')`,
  processes: `insert into processes (id, owner, pid, command_hash, boot_id, started_at) values ('prc_1', 'tool', 42, 'h', 'boot', 0)`,
  context_snapshots: `insert into context_snapshots (session_id, auto_compact, source, updated_at) values ('ses_1', 'auto', 'unknown', 0)`,
  message_token_estimates: `insert into message_token_estimates values ('msg_1', 10, 0)`,
  section_token_cache: `insert into section_token_cache (hash, estimate, created_at) values ('${'a'.repeat(64)}', 10, 0)`,
  token_calibration: `insert into token_calibration values ('m', 1.1, 3, 0)`,
  context_sent_results: `insert into context_sent_results values ('stp_1', 'ok', 0)`,
  tool_definitions: `insert into tool_definitions (name, origin, group_key, description, input_schema, classes, timeout_ms, timeout_max_ms, definition_hash, token_estimate, updated_at) values ('read_file', 'native', 'files', 'Read a file', '{}', '["read"]', 1000, 2000, '${'b'.repeat(64)}', 50, 0)`,
  tool_definitions_fts: `select 1 from tool_definitions_fts where tool_definitions_fts match 'read'`,
  tool_calls: `insert into tool_calls (step_id, run_id, session_id, agent_id, tool_name, args_json, args_digest, classes, view_kind, requested_at,status) values ('stp_1', 'run_1', 'ses_1', 'agt_1', 'read_file', '{}', '${'c'.repeat(64)}', '["read"]', 'read', 0,'running')`,
  shell_jobs: `insert into shell_jobs (id, session_id, step_id, command, cwd, started_at, expires_at, output_path) values ('shj_1', 'ses_1', 'stp_1', 'ls', '/work', 0, 1, '/logs/shj_1')`,
  session_tools: `insert into session_tools values ('ses_1', 'read_file', 0, 0)`,
  agent_inputs: `insert into agent_inputs (id, step_id, run_id) values ('frm_1', 'stp_1', 'run_1')`,
  sandbox_commands: `insert into sandbox_commands(id, roots, started_at) values ('q_1', '[]', 0)`,
  sandbox_instruction_files: `insert into sandbox_instruction_files(command_id,path,fingerprint) values ('q_1','path-hash','content-hash')`,
  tool_call_sealed_args: `insert into tool_call_sealed_args values ('stp_1', 'vk_1', x'00', 0)`,
  approval_retry_waits: `insert into approval_retry_waits values ('run_1')`,
  agent_storage_usage: `select * from agent_storage_usage where agent_id='agt_1'`,
  agent_imports: `insert into agent_imports(id,client_id,staging_dir,manifest,review,created_at,expires_at) values('imp_1','client','/stage','{}','{}',0,1)`,
  blob_derivatives: `insert into blob_derivatives values ('blb_1','thumbnail','1','blb_1','{}')`,
  uploads_pending: `insert into uploads_pending(id,principal,name,declared_size,created_at,expires_at) values ('upl_1','local-desktop','name',0,0,1)`,
  message_attachments: `insert into message_attachments(message_id,ord,blob_id,name,mime,size_bytes) values ('msg_1',0,'blb_1','file','image/png',0)`,
  artifacts: `insert into artifacts(id,agent_id,title,path,type,kind,source,extension,size_bytes,content_hash,mtime_ms,state_changed_at,created_at,updated_at) values ('art_1','agt_1','note','/note','code','code','plain','txt',0,hex(zeroblob(32)),0,0,0,0)`,
  native_tool_files: `insert into native_tool_files values ('stp_1','blb_1')`,
  tool_result_images: `insert into tool_result_images (step_id, ord, blob_id) values ('stp_1', 0, 'blb_1')`,
  artifact_untracked: `insert into artifact_untracked(agent_id,path_hash,fingerprint) values('agt_1',hex(zeroblob(32)),hex(zeroblob(32)))`,
  artifact_versions: `insert into artifact_versions(artifact_id,version,size_bytes,content_hash,author,created_at) values ('art_1',1,0,hex(zeroblob(32)),'user',0)`,
  embedding_spaces: `insert into embedding_spaces(id,kind,model,model_revision,dimensions,recall_floor,vector_only_floor,state,created_at) values ('ems_1','local','e5','v1',384,0.35,0.5,'building',0)`,
  memories: `insert into memories(id,scope,kind,title,content,source,content_hash,created_at,updated_at) values ('mem_1','workspace','fact','k','v','user',hex(zeroblob(32)),0,0)`,
  memory_revisions: `insert into memory_revisions(memory_id,rev,title,content,kind,changed_by,at) values ('mem_1',1,'t','old','fact','user',0)`,
  memories_fts: `select * from memories_fts`,
  skills: `insert into skills(id,name,scope,source,created_at,updated_at) values ('skl_1','report','global','custom',0,0)`,
  skill_versions: `insert into skill_versions(skill_id,version,title,description,instructions,author,created_at) values ('skl_1',1,'Report','Write a report','','user',0)`,
  agent_disabled_skills: `insert into agent_disabled_skills values ('agt_1','skl_1')`,
  skill_writes: `insert into skill_writes values ('run_1','call','agt_1',lower(hex(zeroblob(32))),'{}',0)`,
  skill_external_edits: `insert into skill_external_edits(root,skill_id,dir,tree_hash,version,detected_at) values ('/root','skl_1','/dir',lower(hex(zeroblob(32))),1,0)`,
  skill_materializations: `insert into skill_materializations(root,skill_id,dir,version,tree_hash,ref_count,written_at) values ('/root','skl_1','/dir',1,'h',1,0)`,
  skills_fts: `select * from skills_fts`,
  sync_jobs: `insert into sync_jobs(id,kind) values ('catalogue:catalogue','catalogue')`,
  knowledge_items: `insert into knowledge_items(id,agent_id,kind,origin,name,location,added_at,updated_at) values ('kno_1','agt_1','file','upload','t','loc',0,0)`,
  knowledge_docs: `insert into knowledge_docs(id,item_id,external_id,title,mime,size_bytes,content_hash,markdown_hash,status) values (1,'kno_1','ext','a','text/plain',1,'c','m','indexed')`,
  knowledge_chunks: `insert into knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash) values(1,'kno_1','agt_1',0,'h','a',1,'c')`,
  knowledge_chunks_fts: `select * from knowledge_chunks_fts`,
  embedding_cache: `insert into embedding_cache values('ems_1','c',zeroblob(1536),0)`,
  compactions: `insert into compactions(id,session_id,trigger,strategy,tokens_before,created_at) values ('cmp_1','ses_1','manual','prune',42,0)`,
  context_prunes: `insert into context_prunes values('ses_1','tool_result','stp_1','cmp_1',10)`,
  approvals: `insert into approvals (id, kind, blocking, run_id, session_id, conversation_id, step_id, reason_codes, details, options, requested_at) values ('apr_1', 'tool', 1, 'run_1', 'ses_1', 'cnv_1', 'stp_1', '[]', '[]', '["allow-once","deny"]', 0)`,
  guardrail_rules: `insert into guardrail_rules (id, agent_id, effect, matcher, status, source, approval_id, created_by, created_at) values ('rul_1', 'agt_1', 'allow', '{}', 'active', 'approval', 'apr_1', 'local-desktop', 0)`,
  budgets: `insert into budgets (id, scope, agent_id, limit_micro_usd, basis, created_at, updated_at) values ('bud_1', 'agent-day', 'agt_1', 1000, 'billable', 0, 0)`,
  budget_state: `insert into budget_state values ('bud_1', '2026-01-01', 'ok', 0)`,
  run_budget_extensions: `insert into run_budget_extensions values ('run_1', 100, 0)`,
  guardrail_decisions: `insert into guardrail_decisions (at, run_id, agent_id, principal, tool_name, classes, effective_mode, taint_state, unattended, decision, reason_codes, args_digest) values (0, 'run_1', 'agt_1', 'local-desktop', 'read_file', '[]', 'ask', 'clean', 0, 'allow', '[]', 'h')`,
  session_taint: `insert into session_taint (session_id, state, exposed_at) values ('ses_1', 'exposed', 0)`,
  run_urls: `insert into run_urls values ('run_1', '${'d'.repeat(64)}', 'https://example.com/', 'user', 0)`,
  tainted_files: `insert into tainted_files values ('/work/a.txt', null, '${'e'.repeat(64)}', 'ses_1', 'run_1', 0)`,
  guardrail_first_use: `insert into guardrail_first_use values ('agt_1', 'read_file', 'read', 'apr_1', 0)`,
  guardrail_recipients: `insert into guardrail_recipients (agent_id, account_id, recipient_hash, first_at) values ('agt_1', 'acc_1', '${'f'.repeat(64)}', 0)`,
  egress_hosts: `insert into egress_hosts (host, class, scope, scope_id, source, created_at) values ('example.com', 'write-capable', 'agent', 'agt_1', 'user', 0)`,
  guardrail_state: `update guardrail_state set kill_engaged = 1, engaged_at = 0, engaged_by = 'local-desktop'`,
  unsandboxed_targets: `insert into unsandboxed_targets (target_key, allow_unsandboxed) values ('local', 0)`,
  guardrail_narrowings: `insert into guardrail_narrowings (tbl, row_key, col, value, at, by) values ('agents', 'agt_1', 'permission_mode', '"ask"', 0, 'local-desktop')`,
  needs_you: `insert into needs_you (key, reason, run_id, title_key, href, pending_since) values ('run:run_1', 'approval', 'run_1', 'inbox.k', '/', 0)`,
  mcp_oauth_clients: `insert into mcp_oauth_clients(id,issuer,method,client_id,redirect_uris_json,created_at) values ('oac_1','https://as.test','cimd','https://client.test/app','[]',0)`,
  integration_accounts: `insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values('acc_1','github','one','User','test','token',0)`,
  integration_connection_details: `insert into integration_connection_details values('acc_1',0,'{}')`,
  bridge_chat_buffer: `insert into bridge_chat_buffer values('acc_1','chat','event','user','Ada','Welcome',0)`,
  engine_external_deliveries: `insert into engine_external_deliveries values('acc_1:chat:user','event','cnv_1','run_1','msg_1','external')`,
  integration_account_agents: `insert into integration_account_agents values('acc_1','agt_1')`,
  integration_grants: `insert into integration_grants(integration_id,agent_id,updated_at) values ('github','agt_1',0)`,
  integration_scope_policy: `insert into integration_scope_policy values ('github','read',0)`,
  integration_activity: `insert into integration_activity(id,account_id,integration_id,action_key,action_params_json,result,at) values ('iac_1','acc_1','github','test','{}','pending',0)`,
  integration_host_grants: `insert into integration_host_grants(id,account_id,integration_id,account_label,host_id,kind,vault_ref,revocation,status,created_at,updated_at) values ('ihg_1','acc_1','github','User','hst_1','copy','test','none','active',0,0)`,
  mcp_servers: `insert into mcp_servers(id,name,transport,url,auth_kind,config_hash,created_at,updated_at) values ('mcp_1','first','http','https://a.test','oauth',printf('%064x',0),0,0)`,
  mcp_tools: `insert into mcp_tools(server_id,name,exposed_name,input_schema_json,def_hash,state,risk_json,seen_at) values('mcp_1','a','mcp__first__a','{}','hash','pending','[]',0)`,
  mcp_registry_cache: `insert into mcp_registry_cache values('sample','1.0.0','{}',0)`,
  mcp_elicitations: `insert into mcp_elicitations(id,server_id,mode,schema_json,state,created_at) values ('eli_1','mcp_1','form','{}','expired',0)`,
  mcp_runtimes: `insert into mcp_runtimes values ('node','22','/runtime',printf('%064x',0),22,0,0,null)`,
  mcp_runtime_failures: `insert into mcp_runtime_failures values ('uv',printf('%064x',1),0)`,
  runtime_installs: `insert into runtime_installs(host_id,kind,platform,detected_at) values('hst_local','codex','linux-x64',0)`,
  acp_agents: `insert into acp_agents(id,connection_id,name,command,created_at) values('acp_1','prv_1','Local','/test',0)`,
  chat_mode_grants: `insert into chat_mode_grants(id,conversation_id,agent_id,mode,own_mode,set_at) values('cnv_1/agt_1','cnv_1','agt_1','full-access','ask',0)`,
  runtime_authorizations: `insert into runtime_authorizations(id,digest) values ('flag:codex',printf('%064x',1))`,
  runtime_disclosures: `insert into runtime_disclosures values('codex',1,0)`,
  runtime_full_access_acks: `insert into runtime_full_access_acks(id,runtime,target_key,rows_json,ack_version,accepted_at,accepted_by) values('fac_1','codex','local','[]',1,0,'local-desktop')`,
  runtime_sessions: `insert into runtime_sessions(session_id,agent_id,runtime,cwd,permission_mode,guarantee_level,created_at,updated_at) values('ses_1','agt_1','native','/test','ask','full',0,0)`,
  git_profiles: `insert into git_profiles(id,label,provider,author_name,author_email,created_at,updated_at) values('gpr_1','Main','local','Test','test@example.invalid',0,0)`,
  repos: `insert into repos(id,path,name,owner,object_format,default_branch,created_at,updated_at) values('rep_1','/test','test','local','sha1','main',0,0)`,
  worktrees: `insert into worktrees(id,repo_id,name,path,branch,base_branch,created_at,updated_at) values('wtr_1','rep_1','topic','/topic','topic','main',0,0)`,
  review_notes: `insert into review_notes(id,scope,path,line,side,body,author_kind,created_at) values('rvn_1','wtr_1','readme',1,'new','text','human',0)`,
  pipeline_explanations: `insert into pipeline_explanations(id,repo_id,pipeline_id,state,created_at) values('pxp_1','rep_1','ci','running',0)`,
  koda_pulls: `insert into koda_pulls(repo_id,number,branch,created_at) values ('rep_1',1,'topic',0)`,
  forge_objects: `insert into forge_objects(repo_id,kind,key,sort_at,payload_json,fetched_at) values ('rep_1','pull','1',0,'{}',0)`,
  forge_sync: `insert into forge_sync(repo_id,resource,next_poll_at,interval_ms) values ('rep_1','pulls',0,3000)`,
  terminals: `insert into terminals(id,title,cwd,shell,kind,state,cols,rows,created_at) values ('trm_1','sh','/test','sh','user','starting',80,24,0)`,
  integration_postgres: `insert into integration_postgres(account_id,secret_ref,host,port,tls) values ('acc_1','secret://sec_1','db.test',5432,'verify-full')`,
  mcp_oauth_grants: `insert into mcp_oauth_grants(id,server_id,client_id,resource,issuer,access_token_ref,token_type,status,updated_at) values ('ogr_1','mcp_1','oac_1','https://a.test','https://as.test','secret://sec_01J0000000000000000000000A','Bearer','valid',0)`,
  ...M7_ROWS,
  // M9 (L23 §2.1, §2.2).
  browser_profiles: `insert into browser_profiles (id, kind, agent_id, created_at) values ('bpr_1', 'agent', 'agt_1', 0)`,
  computer_sessions: `insert into computer_sessions (id, kind, run_id, session_id, agent_id, profile_id, driver, started_at) values ('cus_1', 'browser', 'run_1', 'ses_1', 'agt_1', 'bpr_1', 'playwright', 0)`,
  ...M10_ROWS,
};

let t: MigratedTestDb | undefined;
afterEach(() => t?.close());

describe('M1 through M10 schema with foreign_keys = ON (R98)', () => {
  it('takes a minimal row in every table', () => {
    t = migratedTestDb();
    const conn = t.db.conn;
    expect(conn.pragma('foreign_keys', { simple: true })).toBe(1);

    const shadow =
      /^(search_fts|search_titles_tri|tool_definitions_fts|memories_fts|skills_fts|knowledge_chunks_fts)_(data|idx|docsize|config|content)$/;
    const tables = (
      conn
        .prepare(
          "select name from sqlite_schema where type = 'table' and name not in ('sqlite_sequence', 'schema_migrations')",
        )
        .pluck()
        .all() as string[]
    ).filter((name) => !shadow.test(name));
    expect(tables.sort()).toEqual(Object.keys(ROWS).sort());

    for (const [table, sql] of Object.entries(ROWS)) {
      if (sql.startsWith('select')) {
        expect(conn.prepare(sql).all(), table).toHaveLength(1);
      } else {
        expect(conn.prepare(sql).run().changes, table).toBe(1);
      }
    }
    expect(conn.pragma('foreign_key_check')).toEqual([]);
    expect(conn.pragma('integrity_check', { simple: true })).toBe('ok');
  });
});
