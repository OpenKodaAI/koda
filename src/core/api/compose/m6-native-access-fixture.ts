import * as z from 'zod';
import { expect, onTestFinished, vi } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import {
  createIntegrationCatalogue,
  createNativeConnectors,
  type NativeContext,
} from '../../integrations';
import type { Kernel } from './types';
import { KodaError } from '../../kernel';
import { normaliseToolName, toolDigest, type DynamicToolDefinition } from '../../tools';
import { type desktopFixture, turn } from './m4-fixture';
import { buildNativeAccess } from './m6-native-access';
import type { Invocation } from './m6-native-access-authority';
import { desktopSource, projectAccess } from './m6-native-access-source';

export const env = { projectId: 'app', teamId: 'team', key: 'FEATURE', target: 'preview' };
export const file = { path: 'id:one' };

export async function accessFixture(
  integrationId: 'vercel' | 'dropbox' | 'gitlab',
  desktop: ReturnType<typeof desktopFixture>,
  projectFixture?: (k: Kernel) => string,
) {
  const tool =
    integrationId === 'vercel'
      ? 'set_env'
      : integrationId === 'gitlab'
        ? 'push_branch'
        : 'read_file';
  const name = normaliseToolName(integrationId + '__' + tool);
  const { t, k, policy, m3, storage, secrets, engineRuns, runner, current, execute } =
    await desktopSource(desktop, name);
  const { agent, conversationId } = await t.chat();
  await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  await t.client.agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { permissions: { mode: 'full-access', canSendMessages: true, canPublish: true } },
  });
  await t.client.conversations.update({ id: conversationId, permissionMode: 'full-access' });
  const delivered: string[] = [];
  const token = makeCanary();
  let filename = 'data.bin';
  let content = 'inert bytes';
  let valid = true;
  const writes: Request[] = [];
  const catalogue = createIntegrationCatalogue();
  const native = createNativeConnectors({
    catalogue,
    clock: t.clock,
    scopedPush: true,
    transport: {
      async send(request) {
        delivered.push(request.url);
        if (request.url.endsWith('/get_metadata'))
          return Response.json({ id: file.path, name: filename, '.tag': 'file' });
        if (request.url.endsWith('/download')) return new Response(content);
        if (request.url.includes('/api/v4/projects/')) {
          if (request.url.includes('/repository/branches/')) return branchProbe();
          return Response.json({
            id: 4,
            repository_object_format: 'sha256',
            path_with_namespace: 'team/app',
          });
        }
        writes.push(request);
        return Response.json({ created: { key: env.key } });
      },
    },
  });
  onTestFinished(() => native.close());
  const definition = native.definitions(integrationId).find((v) => v.name === tool);
  if (!definition) throw new Error('missing native definition');
  const classification = policy.classify(integrationId, tool, definition.classes);
  if (!classification) throw new Error('missing classification');
  const declared = classification.classes;
  const def: DynamicToolDefinition = {
    name,
    origin: 'integration',
    originRef: integrationId,
    description: 'fixture',
    inputSchema: z.toJSONSchema(definition.input, { io: 'input', target: 'draft-2020-12' }),
    hash: toolDigest(name),
    declared,
    defaults: ['network'],
    timeoutMs: 2_000_000,
    tokenEstimate: 25,
    integration: () =>
      valid
        ? { grant: { access: 'write', askFirst: true, replyInPlace: false }, classes: declared }
        : null,
  };
  current.def = def;
  const account = k.ids.next('acc');
  current.accountId = account;
  const methodIndex = catalogue
    .get(integrationId)
    .auth.findIndex((m) => m.type === 'token' || m.type === 'oauth-pkce');
  const method = catalogue.get(integrationId).auth[methodIndex];
  if (!method) throw new Error('missing method');
  k.db.write(({ conn }) => {
    conn
      .prepare(
        `insert into tool_definitions(name,origin,origin_ref,group_key,description,input_schema,classes,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at)
    values(?,'integration',?,'integration','fixture',?,?,30000,30000,?,25,0)
    on conflict(name) do nothing`,
      )
      .run(
        name,
        integrationId,
        JSON.stringify(def.inputSchema),
        JSON.stringify(def.declared),
        def.hash,
      );
    conn
      .prepare(
        `insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at,is_default)
      values(?,?,'fixture','fixture','fixture',?,0,1)`,
      )
      .run(account, integrationId, method.type);
    conn
      .prepare(
        'insert into integration_connection_details(account_id,method_index,fields_json) values(?,?,?)',
      )
      .run(account, methodIndex, '{}');
  });
  await t.client.integrations.setAgentAccess({
    id: integrationId,
    agentId: agent.id,
    access: 'write',
    askFirst: true,
  });
  await t.client.integrations.setAccountAgents({
    id: integrationId,
    accountId: account,
    agentIds: [agent.id],
  });
  const source = new AbortController();
  const { git, worktree, push, branch, branchProbe, prepare, allowHost, performed, target, plan } =
    projectAccess(k, account, t, projectFixture);
  function signCheckout(runId: string) {
    if (!worktree) return;
    const facts = m3.guardrails.runs.forRun(runId);
    if (!facts) throw new Error('no active run');
    const signed = vi
      .spyOn(m3.guardrails.runs, 'forRun')
      .mockReturnValue({ ...facts, worktreeId: worktree, worktree: t.home });
    const bind = t.db.prepare('update conversations set worktree_id=? where id=?');
    bind.run(worktree, conversationId);
    return () => {
      bind.run(null, conversationId);
      signed.mockRestore();
    };
  }
  const access = buildNativeAccess(k, {
    m3,
    storage,
    secrets,
    active: () => ({ engineRuns, runner }),
    git,
  });
  const context: NativeContext = {
    accountId: account,
    integrationId,
    methodIndex,
    token,
    signal: source.signal,
  };
  let invocation: Invocation | undefined;
  let attached: NativeContext | undefined;
  let failure: unknown;
  execute.mockImplementation(async (definition, _target, call, signal) => {
    const args = z.record(z.string(), z.unknown()).parse(call.args);
    invocation = {
      call,
      tool,
      args,
      accountId: account,
      integrationId,
      classes: definition.effectiveClasses,
      guard: () => {
        if (!valid) throw new KodaError('guardrail.denied');
      },
      signal,
    };
    const reset = signCheckout(call.runId);
    try {
      attached = access(invocation)(context);
      const result = await native.execute(attached, tool, args);
      return { text: JSON.stringify(result.data) };
    } catch (error) {
      failure = error instanceof KodaError ? error.code : 'unexpected error';
      throw error;
    } finally {
      reset?.();
    }
  });
  async function send(args: Record<string, unknown>) {
    await t.load([turn([{ toolCall: { name, args } }]), turn([{ text: 'done' }])]);
    const {
      value: { runId },
    } = await t.client.sessions.send({
      conversationId,
      text: 'Run the reviewed operation',
      delivery: 'queue',
      uploadIds: [],
    });
    return runId;
  }
  async function start(args: Record<string, unknown>) {
    const runId = await send(args);
    await t.waitForRun(runId, 'waiting_approval');
    const approval = (await t.client.approvals.list({ state: 'pending' })).items.find(
      (a) => a.runId === runId,
    );
    if (!approval) throw new Error('missing approval');
    expect(delivered).toEqual([]);
    return {
      runId,
      approve: () => t.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' }),
    };
  }
  return {
    t,
    k,
    m3,
    storage,
    secrets,
    agent,
    account,
    conversationId,
    context,
    start,
    send,
    access,
    native,
    source,
    delivered,
    writes,
    declared,
    project: { push, branch, branchProbe, prepare, allowHost, performed, target, plan },
    error: () => failure,
    current: () => {
      if (!invocation || !attached) throw new Error('no live invocation');
      return { invocation, attached };
    },
    configure: (name: string, bytes: string) => {
      filename = name;
      content = bytes;
    },
    revoke: () => {
      valid = false;
      k.db.write((tx) =>
        k.feed.append(tx, [{ topic: 'agents', entityId: agent.id, op: 'upsert' }]),
      );
    },
  };
}
