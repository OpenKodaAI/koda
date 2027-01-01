import { Client } from '@modelcontextprotocol/client';
import { vi, onTestFinished } from 'vitest';
import { createMcpFrames } from '../../mcp';
import type { DynamicToolSource, DynamicToolDefinition } from '../../tools';
import { openChatTest } from '../testing';
import * as runners from './runner';
import * as tools from './tools';
import { terminalRun } from './testing-run';
import { createM5Bridge } from './m5-bridge';

export const caller = { principal: 'local-desktop' as const, clientId: 'desktop' };
export const blobId = 'blb_' + 'c'.repeat(64);
const resourceUri = 'ui://widget/home';
export async function openFrameChat(url: string, managed = false, delayMs = 0) {
  const prefix = managed ? 'widget__' : 'mcp__widget__';
  const execute = vi.fn<DynamicToolSource['execute']>();
  const defs: DynamicToolDefinition[] = [];
  let target = { serverId: '', accountId: null as string | null, configHash: 'a'.repeat(64) };
  const dynamic: DynamicToolSource = {
    list: () => defs,
    lookup: (name) => defs.find((d) => d.name === name),
    target: () => ({ ...target }),
    execute,
  };
  const create = tools.createTools;
  const makeTools = vi
    .spyOn(tools, 'createTools')
    .mockImplementation((k, d) => create(k, { ...d, dynamic }));
  const makeRunner = vi.spyOn(runners, 'buildRunner');
  const {
    client,
    agent,
    primary,
    clock,
    conversationId,
    send: sendMessage,
  } = await openChatTest(
    url,
    [
      { stream: [{ toolCall: { name: prefix + 'read', args: {} } }] },
      { delayMs, stream: [{ text: 'done' }] },
    ],
    onTestFinished,
  );
  const invocation = makeRunner.mock.calls[0];
  const runner = makeRunner.mock.results[0]?.value;
  makeRunner.mockRestore();
  makeTools.mockRestore();
  if (!invocation || !runner) throw new Error('No runner');
  const [k, { engineRuns, m3 }] = invocation;
  const serverId = k.ids.next('mcp');
  const accountId = managed ? k.ids.next('acc') : null;
  target = { ...target, serverId, accountId };
  const policy = {
    serverId,
    configHash: target.configHash,
    name: 'widget',
    scope: { kind: 'workspace' as const },
    callTimeoutMs: 30000,
    concurrency: 1,
  };
  const db = k.db.conn;
  db.prepare(
    `insert into mcp_servers(id,name,transport,url,enabled,consented_hash,config_hash,created_at,updated_at)
   values (?,'widget','http','https://widget.test',1,?,?,0,0)`,
  ).run(serverId, target.configHash, target.configHash);
  for (const name of ['read', 'write'] as const) {
    const def: DynamicToolDefinition = {
      name: prefix + name,
      origin: managed ? 'integration' : 'mcp',
      originRef: managed ? 'widget' : serverId,
      description: 'Widget ' + name,
      inputSchema: { type: 'object' },
      hash: 'b'.repeat(64),
      declared: [name],
      defaults: [],
      timeoutMs: 30000,
      tokenEstimate: 50,
    };
    defs.push(def);
    db.prepare(
      `insert into tool_definitions(name,origin,origin_ref,group_key,description,input_schema,classes,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at)
    values(?,?,?,?,'widget','{"type":"object"}',?,30000,30000,?,50,0)`,
    ).run(def.name, def.origin, def.originRef, def.origin, JSON.stringify(def.declared), def.hash);
    db.prepare(
      `insert into mcp_tools(server_id,name,exposed_name,input_schema_json,def_hash,approved_hash,state,risk_json,seen_at)
     values (?,?,?,'{}','a','a','approved','[]',0)`,
    ).run(serverId, name, def.name);
  }
  const checkServer = vi.fn();
  const bridge = createM5Bridge(k, {
    engineRuns,
    m3,
    runner,
    checkServer,
    dynamic,
    resolveTool: ({ tool, args }) => ({ toolName: prefix + tool, args, accountId }),
  });
  const peer = new Client({ name: 'widget', version: '1' });
  vi.spyOn(peer, 'readResource').mockResolvedValue({
    contents: [{ uri: resourceUri, text: '<main>widget</main>', mimeType: 'text/html' }],
  });
  const enabled = vi.fn(() => true);
  const frames = createMcpFrames({
    ...k,
    ...bridge,
    enabled,
    open: vi.fn(),
    readBlob: async () => Buffer.from('widget'),
    blobs: { put: async () => ({ id: blobId, sizeBytes: 6 }) },
  });
  onTestFinished(async () => {
    const drain = bridge.close();
    frames.close();
    await drain;
  });
  execute.mockImplementation(async (_def, _target, call) => ({
    text: 'fallback',
    blocks: await frames.enrich({
      ...call,
      caller,
      client: peer,
      policy,
      toolCallId: call.stepId,
      resourceUri,
    }),
  }));
  const send = async (options?: { untilTerminal: AbortSignal }) => {
    const runId = await sendMessage();
    if (options) await terminalRun(k, runId, options.untilTerminal);
    return () => db.prepare('select status from runs where id=?').pluck().get(runId);
  };
  const invoke = async (digit = 'a', index = 0) =>
    frames.appToolCall(
      {
        frameToken: execute.mock.calls[index]?.[2].stepId + ':' + blobId,
        gestureToken: k.clock.now() + ':' + digit.repeat(32),
        tool: 'write',
        args: {},
      },
      caller,
    );
  const pending = () =>
    db.prepare("select id from approvals where state='pending' and kind='tool'").pluck().get() as
      string | undefined;
  return {
    send,
    db,
    primary,
    clock,
    conversationId,
    execute,
    checkServer,
    client,
    invoke,
    pending,
    frames,
    policy,
    peer,
    enabled,
    agent,
    k,
    bridge,
    dynamic,
    target,
  };
}
