import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { shellQuote } from '../../sandbox';
import { desktopFixture, type Desktop } from './m4-fixture';

export const kind = 'claude-cli';

export function claudeDesktop(server: Parameters<typeof desktopFixture>[0]) {
  return desktopFixture(server, undefined, undefined, (home) => ({
    discovery: 'path',
    env: { HOME: home, PATH: home },
    helper: () => ({ command: process.execPath, args: [join(home, 'peer.mjs')] }),
  }));
}

/** What Claude Code answers to `initialize`, before any message (L05 §5.6). */
const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODELS = [
  { value: 'opus', supportsEffort: true, supportedEffortLevels: levels },
  { value: 'sonnet', supportsEffort: true, supportedEffortLevels: levels },
  { value: 'haiku' },
];

type Form = ReturnType<typeof tableForm>;
async function cliConversation(client: Desktop['client'], form: Form) {
  const agentId = (await client.agents.create({ form })).value.id;
  const conversationId = (await client.conversations.create({ kind: 'dm', agentIds: [agentId] }))
    .value.id;
  return { agentId, conversationId };
}

export async function startCliSession(client: Desktop['client'], form: Form) {
  const { agentId, conversationId } = await cliConversation(client, form);
  const {
    value: { sessionId },
  } = await client.sessions.clear({ conversationId });
  return { agentId, conversationId, sessionId };
}

export async function connectClaude(app: Desktop) {
  const peer = join(app.home, 'peer.mjs');
  writeFileSync(
    peer,
    `
import {createInterface} from 'node:readline';
import {appendFileSync, existsSync} from 'node:fs';
const marker=new URL('received',import.meta.url);
const emit=(frame)=>console.log(JSON.stringify(frame));
const lines=createInterface({input:process.stdin});
for await (const line of lines) {
 const msg=JSON.parse(line);
 if(msg.type==='control_request'&&msg.request.subtype==='initialize'){
  emit({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{models:${JSON.stringify(MODELS)}}}});
  continue;
 }
 if(msg.type!=='user')continue;
 const expensive=!existsSync(marker)&&msg.message.content.includes('Spend one run budget');
 appendFileSync(marker,String(process.pid)+'\\n');

 if(msg.message.content.includes('Report expired login')){
  emit({type:'assistant',error:'authentication_failed',message:{content:[]}});
  emit({type:'result',subtype:'error_during_execution',is_error:true,total_cost_usd:0,usage:{input_tokens:12,output_tokens:0}});
  continue;
 }
 const refusal=/Quota window ([0-9]+)/.exec(msg.message.content);
 if(refusal){
  emit({type:'rate_limit_event',rate_limit_info:{status:'rejected',utilization:1,rateLimitType:'five_hour',resetsAt:Number(refusal[1])}});
  emit({type:'result',subtype:'error_during_execution',is_error:true,total_cost_usd:0,usage:{input_tokens:12,output_tokens:0}});
  continue;
 }
 emit({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'test response'}}});
 emit({type:'result',subtype:'success',is_error:false,total_cost_usd:expensive?5:0.01,usage:{input_tokens:12,output_tokens:2}});
}
`,
  );
  writeFileSync(
    join(app.home, 'claude'),
    `#!/bin/sh
case "$1" in
 --version) echo '2.1.351 (Claude Code)';;
 --help) echo '--effort --permission-prompt-tool auth status';;
 auth) echo '{"loggedIn":true,"email":"fixture@example.test"}';;
 *) exec ${shellQuote(process.execPath)} ${shellQuote(peer)} "$@";;
esac
`,
    { mode: 0o700 },
  );
  const { client } = app;
  expect((await client.runtimes.detect({ kind })).value[0]).toMatchObject({
    installed: true,
    supported: true,
  });
  const p = (await client.providers.list({})).find((row) => row.brand === 'anthropic');
  if (!p) throw new Error('No Anthropic provider');
  const connectionId = p.id;
  const activate = (enabled: boolean) =>
    client.runtimes.setFlag({ kind, enabled, disclosureVersion: 1 });
  await activate(true);
  const login = (
    await client.providers.addCredential({ connectionId, kind: 'cli', label: 'Isolated' })
  ).value;
  expect(login).toMatchObject({ kind: 'cli', status: 'ok' });
  const models = await client.providers.models({ connectionId });
  const model = models.find((row) => row.slug === 'sonnet');
  if (!model) throw new Error('Missing CLI model');
  if (!model.enabled) await client.providers.setModelEnabled({ modelId: model.id, enabled: true });
  const form = tableForm(connectionId, { name: 'Runtime', modelId: model.id });
  const { agentId, conversationId } = await cliConversation(client, form);
  return { app, client, target: { agentId }, activate, conversationId };
}
