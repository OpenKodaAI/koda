import { stageFile } from '../context/uploads';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { hashOf } from './config';
import { documentText } from './document-read';
import { descriptors, change, requireConsent, stop, ready, type Server } from './server';
import { page, ttl, type Handlers } from './shared';

async function list(row: Server) {
  const tools = structuredClone(row.tools);
  const toolsHash = await hashOf([row.view.configHash, tools]);
  return { tools, toolsHash };
}
function validate(row: Server, names: string[]) {
  if (
    new Set(names).size !== names.length ||
    names.some((n) => !row.tools.some((t) => t.name === n))
  )
    fail('mcp.hash_stale');
}
function active(ctx: MockContext, id: string) {
  const row = ctx.state.connections.server(id);
  ready(row);
  if (row.view.status !== 'running') fail('mcp.not_running');
  return row;
}
function resourceServer(ctx: MockContext, serverId: string, sessionId: string) {
  const row = active(ctx, serverId);
  const session = ctx.sim.sessions.all().find((s) => s.sessionId === sessionId);
  const conversation = session && ctx.state.conversations.get(session.conversationId);
  const { scope } = row.view;
  if (
    conversation?.status !== 'active' ||
    row.config.hostId ||
    (scope.kind !== 'workspace' &&
      (scope.kind !== 'agent' || scope.id !== conversation.leadAgentId))
  )
    fail('rpc.forbidden');
  return row.logs.head;
}
const document = { uri: 'fixture://readme', name: 'README', mimeType: 'text/plain' };
const prompt = {
  name: 'summary',
  title: 'Summary',
  arguments: [{ name: 'topic', required: false }],
};

export const toolHandlers = {
  'mcp.listTools': ({ serverId }, ctx) => list(ctx.state.connections.server(serverId)),
  'mcp.previewTools': async ({ id }, ctx) => {
    const row = ctx.state.connections.server(id);
    requireConsent(row);
    if (row.view.attention === 'auth') fail('mcp.auth_required');
    if (row.view.attention === 'runtime-missing') fail('mcp.runtime_missing');
    if (!row.tools.length) row.tools = descriptors(row.view.name);
    row.view.status = 'running';
    const version = row.logs.head;
    const snapshot = await list(row);
    if (ctx.state.connections.server(id) !== row || version !== row.logs.head)
      fail('mcp.hash_stale');
    row.preview = {
      clientId: ctx.clientId,
      until: ctx.kernel.now() + ttl,
      toolsHash: snapshot.toolsHash,
    };
    return result(snapshot, change(ctx, row).changeSeq);
  },
  'mcp.setEnabled': ({ id, enabled, toolsHash }, ctx) => {
    const row = ctx.state.connections.server(id);
    if (enabled) {
      requireConsent(row);
      const p = row.preview;
      if (
        !p ||
        p.clientId !== ctx.clientId ||
        p.until <= ctx.kernel.now() ||
        p.toolsHash !== toolsHash
      )
        fail('mcp.hash_stale');
      for (const t of row.tools) {
        t.state = 'approved';
        t.enabled = true;
      }
      delete row.preview;
    } else stop(row);
    row.view.enabled = enabled;
    return change(ctx, row);
  },
  'mcp.reviewTools': async ({ serverId, toolsHash, approve, reject, raise = [] }, ctx) => {
    const row = ctx.state.connections.server(serverId);
    requireConsent(row);
    const version = row.logs.head;
    if (
      (await list(row)).toolsHash !== toolsHash ||
      version !== row.logs.head ||
      ctx.state.connections.server(serverId) !== row
    )
      fail('mcp.hash_stale');
    validate(row, [...approve, ...reject]);
    validate(
      row,
      raise.map((r) => r.name),
    );
    for (const tool of row.tools) {
      if (approve.includes(tool.name)) {
        tool.state = 'approved';
        tool.enabled = true;
      }
      if (reject.includes(tool.name)) {
        tool.state = 'rejected';
        tool.enabled = false;
      }
      const more = raise.find((r) => r.name === tool.name);
      if (more) tool.risk = [...new Set([...tool.risk, ...more.classes])];
    }
    delete row.preview;
    const { changeSeq } = change(ctx, row);
    return result(await list(row), changeSeq);
  },
  'mcp.setToolEnabled': ({ serverId, name, enabled }, ctx) => {
    const row = ctx.state.connections.server(serverId);
    requireConsent(row);
    const t = row.tools.find((item) => item.name === name) ?? fail('mcp.hash_stale');
    t.enabled = enabled;
    delete row.preview;
    return result(t, change(ctx, row).changeSeq);
  },
  'mcp.listResources': ({ serverId, cursor }, ctx) => {
    active(ctx, serverId);
    return page([document], cursor);
  },
  'mcp.listPrompts': ({ serverId }, ctx) => {
    active(ctx, serverId);
    return [prompt];
  },
  'mcp.getPrompt': ({ serverId, name, args }, ctx) => {
    active(ctx, serverId);
    if (name !== prompt.name) fail('mcp.not_found');
    return result(
      {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text',
              text: 'Summarize ' + (args.topic || 'the fixture document') + '.',
            },
          },
        ],
      },
      ctx.kernel.head,
    );
  },
  'mcp.readResource': async ({ serverId, uri, sessionId }, ctx) => {
    active(ctx, serverId);
    if (uri !== document.uri) fail('mcp.not_found');
    if (!sessionId)
      return result({ mimeType: document.mimeType, text: documentText }, ctx.kernel.head);
    const revision = resourceServer(ctx, serverId, sessionId);
    const upload = await stageFile(
      ctx.state.files,
      'resource.txt',
      new TextEncoder().encode(documentText),
    );
    try {
      if (resourceServer(ctx, serverId, sessionId) !== revision) fail('mcp.not_running');
      return result({ upload, blobId: upload.blobId, mimeType: upload.mime }, ctx.kernel.head);
    } catch (reason) {
      ctx.state.files.cancel(upload.uploadId);
      throw reason;
    }
  },
  'mcp.respondElicitation': (input, ctx) => ctx.sim.runs.documents.respond(input, ctx.clientId),
  'mcp.appAvailable': ({ frameToken }, ctx) =>
    ctx.sim.runs.apps.available(frameToken, ctx.clientId),
  'mcp.appToolCall': (input, ctx) => ctx.sim.runs.apps.call(input, ctx.clientId),
} satisfies Handlers;
