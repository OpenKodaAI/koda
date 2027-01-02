import { kernelInit } from './20261211000000_kernel_init';
import { kernelM1 } from './20261214000000_kernel_m1';
import { dbBlobs } from './20261214000100_db_blobs';
import { secretsInit } from './20261214000200_secrets_init';
import { settingsProfile } from './20261214000300_settings_profile';
import { agentsInit } from './20261214000400_agents_init';
import { engineConversations } from './20261214000500_engine_conversations';
import { searchInit } from './20261214000600_search_init';
import { searchTrigramFold } from './20261214000800_search_trigram_fold';
import { inboxInit } from './20261214000700_inbox_init';
import { providersInit } from './20261218000000_providers_init';
import { modelDefaults } from './20261218000100_model_defaults';
import { usageInit } from './20261218000200_usage_init';
import { engineSessions } from './20261221000000_engine_sessions';
import { engineProcesses } from './20261221000100_engine_processes';
import { contextInit } from './20261221000200_context_init';
import { toolsInit } from './20261221000300_tools_init';
import { guardrailsInit } from './20261221000400_guardrails_init';
import { rowMac } from './20261221000500_row_mac';
import { needsYou } from './20261221000600_needs_you';
import { providersRowMac } from './20261221000700_providers_row_mac';
import { engineStepBlocks } from './20261221000800_engine_step_blocks';
import { contextSentResults } from './20261221000900_context_sent_results';
import { toolsSealedArgs } from './20261221001100_tools_sealed_args';
import { guardrailsQuarantine } from './20261221001200_guardrails_quarantine';
import { guardrailsRetries } from './20261221001300_guardrails_retries';
import { storageAgents } from './20261222000000_storage_agents';
import { uploadsArtifacts } from './20261222000100_uploads_artifacts';
import { memoryInit } from './20261222000200_memory_init';
import { skillsInit } from './20261222000300_skills_init';
import { knowledgeSync } from './20261222000400_knowledge_sync';
import { skillHistory } from './20261222000600_skill_history';
import { artifactUntracked } from './20261222000800_artifact_untracked';
import { toolResultImages } from './20261222000900_tool_result_images';
import { artifactOrigins } from './20261222000700_artifact_origins';
import { contextCompactions } from './20261222000500_context_compactions';
import { mcpClients } from './20261223000000_mcp_clients';
import { integrationAccounts } from './20261223000100_integrations_accounts';
import { mcpServers } from './20261223000200_mcp_servers';
import { integrationConnectionDetails } from './20261223000600_integration_connection_details';
import { uiFormBindings } from './20261223000700_ui_form_bindings';
import { externalIntake } from './20261223000800_external_intake';
import { mcpDependencyCount } from './20261223000900_mcp_dependency_count';
import { runtimesInit } from './20261224000000_runtimes_init';
import { codeProjects } from './20261224000100_code_projects';
import { engineWorktree } from './20261224000200_engine_worktree';
import { forgeInit } from './20261224000300_forge_init';
import { terminalsInit } from './20261224000400_terminals_init';
import { integrationsPostgres } from './20261224000500_integrations_postgres';
import { cliCopies } from './20261224001200_cli_copies';
import { nativeToolFiles } from './20261224001300_native_tool_files';
import { channelMembers } from './20261224001100_channel_members';
import { skillProofs } from './20261224001000_skill_proofs';
import { codePurpose } from './20261224000900_code_purpose';
import { codeReview } from './20261224000800_code_review';
import { runtimeAuthority } from './20261224000700_runtime_authority';
import { codeRetention } from './20261224000600_code_retention';
import { mcpReviewFields } from './20261223000500_mcp_review_fields';
import { integrationGrantKey } from './20261223000400_integration_grant_key';
import { mcpGrants } from './20261223000300_mcp_grants';
import { workflowInit } from './20261225000000_workflow_init';
import { taskSources } from './20261225000100_task_sources';
import { tasksInit } from './20261225000200_tasks_init';
import { taskSync } from './20261225000300_task_sync';
import { issueLinks } from './20261225000400_issue_links';
import { automationsInit } from './20261225000500_automations_init';
import { eventIntake } from './20261225000600_event_intake';
import { bridgesInit } from './20261225000700_bridges_init';
import { conversationWork } from './20261225000800_conversation_work';
import { channelWork } from './20261225000900_channel_work';
import { notificationLog } from './20261225001000_notification_log';
import { runStart } from './20261225001100_run_start';
import { usageReports } from './20261229000000_usage_reports';
import { messageAuthors } from './20261229000100_message_authors';
import { searchKind } from './20261229000200_search_kind';
import { computerInit } from './20261230000000_computer_init';
import { remoteInit } from './20261231000000_remote_init';
import { hostsInit } from './20261231000100_hosts_init';
import { hostLink } from './20261231000200_host_link';
import { hostAutonomy } from './20261231000300_host_autonomy';
import { hostSide } from './20261231000400_host_side';
import { linkRuns } from './20261231000500_link_runs';
import { installsOnHosts } from './20261231000600_installs_on_hosts';
import { owedRewinds } from './20261231000700_owed_rewinds';
import { seenSwitches } from './20261231000800_seen_switches';
import { remoteLifetime } from './20270101000100_remote_lifetime';
import { agentsDropTemperature } from './20270102000000_agents_drop_temperature';
import { integrationMethodOrder } from './20270102000100_integration_method_order';
import { engineChatModes } from './20270102000200_engine_chat_modes';
import { codePlainFolders } from './20270102000300_code_plain_folders';
import { inboxSettled } from './20270102000500_inbox_settled';
import { modelDefaultsUltra } from './20270102000800_model_defaults_ultra';
import { providersResync } from './20270102000900_providers_resync';
import { runtimesVendorClis } from './20270102010000_runtimes_vendor_clis';
import { streamingMessages } from './20270101000000_engine_streaming_messages';
import type { Migration } from './types';

export type { Migration } from './types';

/** Every migration this binary knows, in any order (the runner sorts by id). */
export const MIGRATIONS: readonly Migration[] = [
  kernelInit,
  kernelM1,
  dbBlobs,
  secretsInit,
  settingsProfile,
  agentsInit,
  engineConversations,
  searchInit,
  inboxInit,
  searchTrigramFold,
  providersInit,
  modelDefaults,
  usageInit,
  engineSessions,
  engineProcesses,
  contextInit,
  toolsInit,
  guardrailsInit,
  rowMac,
  needsYou,
  providersRowMac,
  engineStepBlocks,
  contextSentResults,
  toolsSealedArgs,
  guardrailsQuarantine,
  guardrailsRetries,
  storageAgents,
  uploadsArtifacts,
  memoryInit,
  skillsInit,
  knowledgeSync,
  contextCompactions,
  skillHistory,
  artifactOrigins,
  artifactUntracked,
  toolResultImages,
  mcpClients,
  integrationAccounts,
  mcpServers,
  mcpGrants,
  integrationGrantKey,
  mcpReviewFields,
  integrationConnectionDetails,
  uiFormBindings,
  externalIntake,
  mcpDependencyCount,
  runtimesInit,
  codeProjects,
  engineWorktree,
  forgeInit,
  terminalsInit,
  integrationsPostgres,
  codeRetention,
  runtimeAuthority,
  codeReview,
  codePurpose,
  skillProofs,
  channelMembers,
  cliCopies,
  nativeToolFiles,
  workflowInit,
  taskSources,
  tasksInit,
  taskSync,
  issueLinks,
  automationsInit,
  eventIntake,
  bridgesInit,
  conversationWork,
  channelWork,
  notificationLog,
  runStart,
  usageReports,
  messageAuthors,
  searchKind,
  computerInit,
  remoteInit,
  hostsInit,
  hostLink,
  hostAutonomy,
  hostSide,
  linkRuns,
  installsOnHosts,
  owedRewinds,
  seenSwitches,
  streamingMessages,
  remoteLifetime,
  agentsDropTemperature,
  integrationMethodOrder,
  engineChatModes,
  codePlainFolders,
  inboxSettled,
  modelDefaultsUltra,
  providersResync,
  runtimesVendorClis,
];

/** The newest migration id: the `schema.head` of a database this binary has migrated. */
export const SCHEMA_HEAD: string = MIGRATIONS.map((m) => m.id).reduce((a, b) => (a > b ? a : b));
