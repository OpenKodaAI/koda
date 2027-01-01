import { expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { DynamicToolDefinition, DynamicToolSource } from '../../tools';
import { delivered } from './m5-reply-fixture';
import { replyFacts } from './m5-reply';
import * as runner from './runner';
import * as tools from './tools';

async function fixture() {
  const create = tools.createTools;
  const build = vi.spyOn(runner, 'buildRunner');
  const execute = vi.fn<DynamicToolSource['execute']>().mockResolvedValue({ text: 'sent' });
  const name = 'telegram__reply';
  const def: DynamicToolDefinition = {
    name,
    origin: 'integration',
    originRef: 'telegram',
    description: 'Reply',
    inputSchema: { type: 'object' },
    hash: 'b'.repeat(64),
    declared: ['write', 'send', 'network'],
    defaults: [],
    timeoutMs: 30000,
    tokenEstimate: 25,
  };
  const dynamic: DynamicToolSource = {
    lookup: (key) => (key === name ? def : undefined),
    list: () => [def],
    target: () => ({ serverId: null, accountId, configHash: 'a'.repeat(64) }),
    execute,
  };
  vi.spyOn(tools, 'createTools').mockImplementation((k, d) => create(k, { ...d, dynamic }));
  let accountId: string | null = null;
  const h = await delivered(() => startFakeProviderServer([...defaultRoutes]));
  const { k, run, receipt, t } = h;
  accountId = h.accountId;
  const built = build.mock.results[0];
  if (built?.type !== 'return') throw new Error('No pipeline');
  const pipeline = built.value.pipeline();
  build.mock.calls[0]?.[1].m3.safety.limits.loop.begin(receipt.runId, {
    maxSteps: 60,
    maxRunMinutes: 30,
    unattended: true,
  });
  def.integration = (args, live) => ({
    ...replyFacts(k, {
      accountId: h.accountId,
      run: live,
      integrationId: 'telegram',
      name: 'reply',
      recipientArgs: ['chat_id'],
      replyTool: true,
      args,
    }),
    classes: def.declared,
    grant: { access: 'write', askFirst: true, replyInPlace: true },
  });
  t.db.prepare("update runs set status='running' where id=?").run(receipt.runId);
  t.db
    .prepare(
      `insert into tool_definitions(name,origin,origin_ref,group_key,description,input_schema,classes,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at)
    values(?,'integration','telegram','integration','reply','{"type":"object"}',?,30000,30000,?,25,0)
    on conflict(name) do nothing`,
    )
    .run(name, JSON.stringify(def.declared), def.hash);
  const call = {
    runId: receipt.runId,
    agentId: run.agentId,
    sessionId: run.sessionId,
    toolName: name,
    providerCallId: null,
    args: { chat_id: 'team', text: 'thanks' },
    stepId: k.ids.next('stp'),
  };
  return { ...h, call, execute, pipeline };
}

it.each([9, 59])(
  'L09 AC 25 / L16 AC 33: dispatch the last available reply after %i prior reservations',
  async (prior) => {
    const { t, run, call, execute, pipeline, built } = await fixture();
    const insert = t.db.prepare(`insert into guardrail_decisions
  (at,run_id,agent_id,principal,tool_name,classes,effective_mode,taint_state,unattended,decision,reason_codes,args_digest)
  values(?,?,?,'system','telegram__reply','["send"]','ask','tainted',1,'allow','["preauthorised_send"]','digest')`);
    for (let i = 0; i < prior; i++)
      insert.run(t.clock.now(), prior === 9 ? call.runId : 'other' + String(i), run.agentId);
    const out = await pipeline.run(call, new AbortController().signal);
    expect(
      t.db
        .prepare('select reason_codes from guardrail_decisions where step_id=?')
        .pluck()
        .get(call.stepId),
    ).toBe('["preauthorised_send"]');
    expect(out.status).toBe('done');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(
      built.policy.guardrails.decide({
        ...call,
        stepId: 'next',
        classes: ['send'],
        argsDigest: 'a'.repeat(64),
      }).decision,
    ).toBe('ask');
  },
);
