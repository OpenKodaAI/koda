import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runRoot } from '../../artifacts';
import { replyFacts } from './m5-reply';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { delivered } from './m5-reply-fixture';

const message = { chat_id: 'team', text: 'See https://example.org/map?q=1#port' };
async function ready() {
  const h = await delivered(() => startFakeProviderServer([...defaultRoutes]));
  const { t, receipt, accountId, run, k } = h;
  // Reopen the completed fake-model turn to exercise decision time without a racing driver.
  t.db.prepare("update runs set status='running' where id=?").run(receipt.runId);
  const input = {
    accountId,
    run,
    integrationId: 'telegram',
    name: 'reply',
    recipientArgs: ['chat_id'],
    replyTool: true,
    args: message,
  };
  const facts = (args: Record<string, unknown> = message) => replyFacts(k, { ...input, args });
  return { ...h, input, facts };
}

it('L09 AC 25: compare the single account, sender and verbatim URLs of the triggering message', async () => {
  const { input, facts, k } = await ready();
  expect(facts()).toEqual({
    recipient: { integrationId: 'telegram', accountId: input.accountId, target: 'team' },
    urls: ['https://example.org/map?q=1#port'],
    plain: true,
    replyInPlace: true,
  });
  expect(facts({ ...message, chat_id: 'guest' }).replyInPlace).toBe(true);
  expect(facts({ ...message, link_preview_options: { is_disabled: true } }).replyInPlace).toBe(
    true,
  );
  expect(
    replyFacts(k, { ...input, recipientArgs: ['text'], args: { chat_id: 'other', text: 'team' } })
      .replyInPlace,
  ).toBe(false);
  for (const change of [
    { name: 'send_message' },
    { integrationId: 'slack' },
    { replyTool: false },
    { accountId: 'acc_01J0000000000000000000000B' },
    { recipientArgs: [] },
    { run: { ...input.run, agentMacValid: false } },
    { run: { ...input.run, sessionId: 'other' } },
  ])
    expect(replyFacts(k, { ...input, ...change }).replyInPlace).toBe(false);
  for (const extra of [
    { chat_id: 'other' },
    { chat_id: ['team', 'other'] },
    { cc: 'other' },
    { text: 'https://example.org/map?q=1#else' },
    { text: 'https://example.org/map?q=1#port2' },
    { text: 'https://example.org/map?q=1#port!' },
    { text: 'ftp://example.org/else' },
    { text: 'see https://example.org/map?q=1#port https://other.org' },
    { blocks: [{ url: 'https://other.org' }] },
    { thread_id: 'other' },
    { link_preview_options: { is_disabled: false } },
    { attachments: [{ id: 'unknown' }] },
  ])
    expect(facts({ ...message, ...extra }).replyInPlace).toBe(false);
  const owner = { ...input.run, instructionSource: 'owner' as const };
  expect(replyFacts(k, { ...input, run: owner })).toMatchObject({
    recipient: { target: 'team' },
    replyInPlace: false,
  });
});

it('L09 AC 25: a stale or ambiguous delivery, disconnected account or inactive agent loses the exception', async () => {
  const { t, facts, run } = await ready();
  for (const statement of [
    "update agents set state='paused'",
    'delete from integration_account_agents',
    "update integration_accounts set status='expired'",
    'update integration_accounts set expires_at=0',
    `insert into guardrail_narrowings(tbl,row_key,col,value,at,by) values('agents','${run.agentId}','perm_audience','"only-me"',0,'system')`,
    "update agents set perm_audience='only-me'",
    'update conversations set hidden=0',
    "update engine_external_deliveries set message_id='other'",
    "update engine_external_deliveries set instruction_source='owner'",
    "update messages set text=text||'!', blocks=replace(blocks,'#port','#port!') where author_kind='user'",
    "update messages set text='another turn' where author_kind='user'",
    "insert into engine_external_deliveries select thread_key,'different',conversation_id,run_id,message_id,instruction_source from engine_external_deliveries",
    'delete from engine_external_deliveries',
  ]) {
    t.db.exec('savepoint stale');
    try {
      t.db.exec(statement);
      expect(facts().replyInPlace, statement).toBe(false);
    } finally {
      t.db.exec('rollback to stale; release stale');
    }
  }
  expect(facts().replyInPlace).toBe(true);
});

it('L16 AC 33: production policy checks ask-first, external reads and the eleventh committed reply', async () => {
  const { k, deps, built, receipt, run, input } = await ready();
  let enabled = true;
  let read = false;
  const guard = built.policy.guardrails;
  vi.spyOn(deps.tools, 'lookup').mockImplementation(() => ({
    classes: [],
    dynamicClasses: false,
    integration: (args, live) => ({
      ...replyFacts(k, { ...input, args, run: live, replyTool: !read }),
      classes: read ? ['read', 'network'] : ['write', 'send', 'network'],
      grant: { access: 'write', askFirst: true, replyInPlace: enabled },
    }),
  }));
  const call = {
    runId: receipt.runId,
    sessionId: run.sessionId,
    agentId: run.agentId,
    toolName: 'telegram__reply',
    classes: [],
    argsDigest: 'a'.repeat(64),
    args: message,
    stepId: 'step',
  };
  read = true;
  for (let i = 0; i < 2; i++)
    expect(guard.decide(call)).toMatchObject({
      decision: 'ask',
      reasonCodes: ['external_read'],
      alwaysOffered: false,
    });
  read = false;
  enabled = false;
  expect(guard.decide(call).reasonCodes).toContain('grant_ask_first');
  enabled = true;
  for (let i = 0; i < 10; i++) {
    const step = { ...call, stepId: k.ids.next('stp') };
    const decision = guard.decide(step);
    expect(decision.reasonCodes).toEqual(['preauthorised_send']);
    k.db.write((tx) => guard.recordDecision(tx, step, decision, null));
  }
  expect(guard.decide(call).reasonCodes).toContain('tainted_sensitive');
});

it('L09 AC 25: the agent budget includes other runs until the rolling hour expires', async () => {
  const { t, run, facts } = await ready();
  const insert = t.db.prepare(`insert into guardrail_decisions
  (at,run_id,agent_id,principal,tool_name,classes,effective_mode,taint_state,unattended,decision,reason_codes,args_digest)
  values(?,?,?,'system','telegram__reply','["send"]','ask','tainted',1,'allow','["preauthorised_send"]','digest')`);
  const at = t.clock.now();
  for (let i = 0; i < 59; i++) insert.run(at, 'other' + String(i), run.agentId);
  insert.run(at, 'elsewhere', 'another-agent');
  expect(facts().replyInPlace).toBe(true);
  insert.run(at - 3_600_000 + 1, 'earlier', run.agentId);
  expect(facts().replyInPlace).toBe(false);
  t.clock.advance(1);
  expect(facts().replyInPlace).toBe(true);
});

it('L09 AC 25: require a completed write and the current artifact version from this external run', async () => {
  const { t, run, receipt, facts, k } = await ready();
  const { agentId, sessionId } = run;
  const { conversationId, runId } = receipt;
  const path = join(runRoot(run.outputDir, { conversationId, external: true }), 'draft.md');
  const id = k.ids.next('art');
  const hash = 'a'.repeat(64);
  t.db
    .prepare(
      `insert into artifacts(id,agent_id,title,path,type,kind,source,extension,size_bytes,
    content_hash,mtime_ms,origin_kind,origin_id,run_id,state_changed_at,created_at,updated_at)
    values(?,?,'Draft',?,'markdown','document','plain','md',1,?,0,'conversation',?,?,0,0,0)`,
    )
    .run(id, agentId, path, hash, conversationId, runId);
  t.db
    .prepare(
      `insert into artifact_versions(artifact_id,version,size_bytes,content_hash,author,run_id,created_at)
    values(?,1,1,?,'agent',?,0)`,
    )
    .run(id, hash, runId);
  const send = (file: string) => facts({ ...message, attachments: [file] }).replyInPlace;
  expect(send(id)).toBe(false);
  const step = k.ids.next('stp');
  t.db
    .prepare(
      "insert into steps(id,run_id,session_id,ord,kind,status,created_at) values(?,?,?,99,'tool','done',0)",
    )
    .run(step, runId, sessionId);
  t.db
    .prepare(
      `insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,args_json,args_digest,classes,status,target,view_kind,requested_at)
  values(?,?,?,?,'write_file','{"path":"draft.md"}',?,'["write"]','done','draft.md','edit',0)`,
    )
    .run(step, runId, sessionId, agentId, hash);
  expect(send(id)).toBe(true);
  expect(send(path)).toBe(true);
  expect(facts({ ...message, attachments: [id, 'unknown'] }).replyInPlace).toBe(false);
  expect(send(join(run.outputDir, 'draft.md'))).toBe(false);
  t.db.exec("update artifact_versions set author='external'");
  expect(send(id)).toBe(false);
});

it('L09 AC 61: a sender in another bridge thread cannot borrow the original delivery', async () => {
  const { t, input, k, facts } = await ready();
  const key = input.accountId + ':team:other';
  t.db.prepare("update conversations set external_thread_key=? where origin='bridge'").run(key);
  expect(facts().replyInPlace).toBe(false);
  t.db.prepare('update engine_external_deliveries set thread_key=?').run(key);
  expect(replyFacts(k, { ...input, args: { ...message, chat_id: 'guest' } }).replyInPlace).toBe(
    false,
  );
  expect(facts({ ...message, chat_id: 'other' }).replyInPlace).toBe(true);
});

it('L09 AC 5: owner recipient rules see every address, and URL rules see nested content', async () => {
  const { input, k } = await ready();
  const owner = {
    ...input,
    run: { ...input.run, instructionSource: 'owner' as const },
    integrationId: 'gmail',
    recipientArgs: ['to', 'cc', 'bcc'],
  };
  const direct = replyFacts(k, { ...owner, args: { to: ['team'] } });
  expect(direct.recipient?.target).toBe('team');
  const copy = replyFacts(k, {
    ...owner,
    args: { to: 'team', cc: ['else'], blocks: [{ url: 'https://example.org/else' }] },
  });
  expect(copy.recipient?.target).toContain('else');
  expect(copy.recipient?.target).not.toBe('team');
  expect(copy.urls).toEqual(['https://example.org/else']);
  expect(copy.replyInPlace).toBe(false);
});
