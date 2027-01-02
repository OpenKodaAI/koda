/**
 * Frames of `codex app-server` 0.178.0 and 0.180.0, recorded on 2027-01-02 against a local fake of
 * the model with the tool servers that Koda configures. Ids are shortened. The list of the server's
 * requests is complete: `codex app-server generate-ts` of both versions (L05 §5.6).
 */
export const CODEX_SERVER_REQUESTS = [
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/tool/requestUserInput',
  'mcpServer/elicitation/request',
  'item/permissions/requestApproval',
  'item/tool/call',
  'account/chatgptAuthTokens/refresh',
  'attestation/generate',
  'applyPatchApproval',
  'execCommandApproval',
] as const;

/** The thread and the turn of the adapter's fixture. */
export const ROOT = { threadId: 'T', turnId: 'turn' };
export const HELPER = { threadId: 'helper-thread', turnId: 'helper-turn' };
type At = typeof ROOT;

type Extra = Record<string, unknown>;
export const mcpItem = (server: string, tool: string, extra: Extra = {}) => ({
  type: 'mcpToolCall',
  id: 'call0',
  server,
  environmentId: null,
  tool,
  status: 'inProgress',
  arguments: { name: 'x' },
  appContext: null,
  mcpAppUi: null,
  pluginId: null,
  readOnlyHint: null,
  result: null,
  error: null,
  durationMs: null,
  ...extra,
});
export const item = (phase: 'started' | 'completed', body: Extra, at: At = ROOT) => ({
  method: `item/${phase}`,
  params: { item: body, ...at },
});

/** "May this tool run?", which Codex asks as a form without fields and without the id of the call. */
export const toolQuestion = (id: number, server: string, tool: string, at: At = ROOT) => ({
  id,
  method: 'mcpServer/elicitation/request',
  params: {
    ...at,
    serverName: server,
    environmentId: null,
    mode: 'form',
    _meta: {
      codex_approval_kind: 'mcp_tool_call',
      persist: ['session', 'always'],
      tool_name: tool,
      tool_description: 'A tool',
      tool_params: { name: 'x' },
      tool_params_display: [{ name: 'name', value: 'x', display_name: 'name' }],
    },
    message: `Allow the ${server} MCP server to run tool "${tool}"?`,
    requestedSchema: { type: 'object', properties: {} },
  },
});
export const commandQuestion = (id: number, at: At = ROOT, extra: Extra = {}) => ({
  id,
  method: 'item/commandExecution/requestApproval',
  params: {
    kind: 'command',
    ...at,
    itemId: 'command-1',
    startedAtMs: 1798854590860,
    environmentId: 'local',
    reason: null,
    command: 'printf local',
    cwd: '.',
    ...extra,
  },
});

/** A helper of Codex begins: the announcement in the turn that asked for it, and its own turn. */
export const helperStarts = [
  item('started', {
    type: 'subAgentActivity',
    model: 'x',
    reasoningEffort: 'low',
    id: 'spawn',
    kind: 'started',
    agentThreadId: HELPER.threadId,
    agentPath: '/root/t',
  }),
  {
    method: 'turn/started',
    params: {
      threadId: HELPER.threadId,
      turn: { id: HELPER.turnId, rootTurnId: ROOT.turnId, items: [], status: 'inProgress' },
    },
  },
] as const;

/** `send_message_to_user_async` and `request_user_input_async`: whole, without a single delta. */
export const messageAtOnce = (phase: 'started' | 'completed', id: string, text: string) =>
  item(phase, {
    type: 'agentMessage',
    moderation: null,
    id,
    text,
    phase: null,
    memoryCitation: null,
    delivery: 'async',
    questions: null,
    fileEnvironment: null,
  });
