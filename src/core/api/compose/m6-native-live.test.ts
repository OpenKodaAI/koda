import { tokenAccount } from './m5-grants-fixture';
import { expect, it, onTestFinished, vi } from 'vitest';
import * as z from 'zod';
import type { Id } from '@koda/contracts/ids';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { OAuthTransport } from '../../provider-net';
import * as testing from '../testing';
import { desktopFixture, turn } from './m4-fixture';
import { env } from './m6-native-access-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const id = 'vercel';

async function setup() {
  const token = makeCanary(),
    answer = makeCanary();
  let attempts = 0;
  const accepted: boolean[] = [];
  const transport: OAuthTransport = {
    checkOAuth: vi.fn(),
    async send(request) {
      if (request.headers.get('authorization') !== 'Bearer ' + token)
        return new Response(null, { status: 401 });
      if (request.method === 'GET' && request.url === 'https://api.vercel.com/v2/user')
        return Response.json({ user: { id: 'actor', username: 'tester', name: 'Tester' } });
      if (request.method === 'POST') {
        attempts++;
        const payload = z
          .strictObject({
            key: z.string(),
            type: z.literal('sensitive'),
            target: z.array(z.string()),
            value: z.string(),
          })
          .safeParse(await request.json());
        accepted.push(
          request.url ===
            'https://api.vercel.com/v10/projects/' + env.projectId + '/env?teamId=' + env.teamId &&
            payload.success &&
            payload.data.key === env.key &&
            payload.data.value === answer &&
            payload.data.target.join(',') === env.target,
        );
        return Response.json({ created: { key: env.key } });
      }
      return new Response(null, { status: 404 });
    },
  };
  const open = testing.openTestCore;
  const boot = vi
    .spyOn(testing, 'openTestCore')
    .mockImplementation((config, dir, overrides) =>
      open(config, dir, { ...overrides, connections: { transport } }),
    );
  onTestFinished(() => boot.mockRestore());
  const t = await desktop();
  const { integrations, agents, conversations, guardrails } = t.client;
  const accountId = await tokenAccount(t, id, token);
  const { agent, conversationId } = await t.chat();
  const agentId = agent.id;
  await guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  await agents.update({
    id: agentId,
    rev: agent.rev,
    patch: { permissions: { mode: 'full-access', canSendMessages: true } },
  });
  await conversations.update({ id: conversationId, permissionMode: 'full-access' });
  await integrations.setScopeEnabled({ id, scopeId: 'deployments:write', enabled: true });
  await integrations.setAgentAccess({ id, agentId, access: 'write', askFirst: true });
  await integrations.setAccountAgents({ id, accountId, agentIds: [agentId] });
  return {
    t,
    accountId,
    agentId,
    conversationId,
    token,
    answer,
    accepted,
    attempts: () => attempts,
  };
}

async function request() {
  const h = await setup();
  const { t, conversationId } = h;
  const { sessions, approvals } = t.client;
  await t.load([
    turn([{ toolCall: { name: 'vercel__set_env', args: env } }]),
    turn([{ text: 'done' }]),
  ]);
  const {
    value: { runId },
  } = await sessions.send({
    conversationId,
    text: 'Set the reviewed preview environment variable',
    delivery: 'queue',
    uploadIds: [],
  });
  await t.waitForRun(runId, 'waiting_approval');
  const pending = (await approvals.list({ state: 'pending' })).items.find((v) => v.runId === runId);
  if (!pending) throw new Error('Missing permission request');
  const form = () =>
    t.db
      .prepare<[string], { id: Id<'sfm'> }>(
        "select id from secure_forms where run_id=? and state='pending'",
      )
      .get(runId);
  expect(form()).toBeUndefined();
  await approvals.answer({ approvalId: pending.id, answer: 'allow-once' });
  await t.waitForRun(runId, 'waiting_input');
  const current = form();
  if (!current) throw new Error('Missing secure form');
  expect(h.attempts()).toBe(0);
  return {
    ...h,
    runId,
    form,
    submit: () =>
      t.client.secrets.submitRequested({ requestId: current.id, values: { value: h.answer } }),
  };
}

it.each(['approve', 'unlink'] as const)(
  'L16 AC 27 / L03 AC 8: compose secure environment entry and %s after the normal request deadline',
  async (action) => {
    const h = await request();
    const { t, runId, token, answer } = h;
    t.clock.advance(40_000);
    expect(h.form()).toBeDefined();
    if (action === 'approve') {
      expect((await h.submit()).value).toEqual({ ok: true, refs: {} });
    } else {
      await t.client.integrations.setAccountAgents({ id, accountId: h.accountId, agentIds: [] });
    }
    await t.waitForRun(runId);
    expect(h.attempts()).toBe(action === 'approve' ? 1 : 0);
    expect(h.accepted).toEqual(action === 'approve' ? [true] : []);
    expect(h.form()).toBeUndefined();
    assertCanaryFreeSync({
      markers: [token, answer],
      payloads: [
        await t.calls(),
        t.db.prepare('select * from integration_activity').all(),
        t.db.prepare('select * from tool_calls').all(),
        t.db.prepare('select blocks from messages').all(),
        t.db.prepare('select payload from events').all(),
      ],
    });
  },
);
