import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { InstallKindSchema } from '@koda/contracts/entities/runtime-access';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { codexPeer } from '../../../../test/fixtures/m6-codex-peer';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { ToolCtx } from '../../tools';
import { startCliSession } from './m6-cli-fixture';
import { connectSubscription, noLauncher } from './m6-codex-client-fixture';
import type { Desktop } from './m4-fixture';
import { channelDesktop, says } from './m7-channels-fixture';

/** Two members on command-line runtimes in one channel (L19 §5.10, L05 §2.3). */

/** An ACP agent that writes down what it is asked and answers with a fixed text. */
const acpPeer = String.raw`
const {appendFileSync}=require('node:fs');
const emit=frame=>console.log(JSON.stringify({jsonrpc:'2.0',...frame}));
const configOptions=[{id:'model',category:'model',name:'Model',type:'select',currentValue:'selected',
  options:[{value:'selected',name:'Selected'}]}];
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  if(method==='initialize')
    return emit({id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}});
  if(method==='session/new')return emit({id,result:{sessionId:'fern-session',configOptions}});
  if(method==='session/set_config_option')return emit({id,result:{configOptions}});
  if(method!=='session/prompt')return;
  appendFileSync(process.argv[2],JSON.stringify(params.prompt[0].text)+'\n');
  const content={type:'text',text:'Fern counted 12 boats.'};
  emit({method:'session/update',params:{sessionId:'fern-session',
    update:{sessionUpdate:'agent_message_chunk',content}}});
  emit({id,result:{stopReason:'end_turn'}});
});
`;

const texts = (path: string): string[] =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string)
    : [];

async function acpMember(app: Desktop, trace: string): Promise<string> {
  const script = join(app.home, 'fern.cjs');
  writeFileSync(script, acpPeer);
  const { runtimes, providers } = app.client;
  const { value: peer } = await runtimes.addAcpAgent({
    name: 'Fern',
    command: process.execPath,
    args: [script, trace],
  });
  await runtimes.trustAcpAgent({ id: peer.id, reviewHash: peer.reviewHash });
  await runtimes.detect({ kind: InstallKindSchema.parse('acp:' + peer.id) });
  await runtimes.setFlag({ kind: 'acp', enabled: true, disclosureVersion: 1 });
  const { connectionId } = peer;
  await providers.addCredential({ connectionId, kind: 'cli', label: 'Fern' });
  const model = (await providers.models({ connectionId })).find((m) => m.slug === 'selected');
  if (!model) throw new Error('no ACP model');
  if (!model.enabled) await providers.setModelEnabled({ modelId: model.id, enabled: true });
  const form = tableForm(connectionId, { name: 'Fern', modelId: model.id });
  return (await startCliSession(app.client, form)).agentId;
}

/** A desktop whose first member works on Codex and writes down what it is asked. */
async function codexTeam() {
  const d = await channelDesktop(async () => {
    const { app } = await connectSubscription('codex', () =>
      startFakeProviderServer([...defaultRoutes]),
    );
    return app;
  });
  const { t } = d;
  const heardByMoss = join(t.home, 'moss');
  const second = codexPeer.match(
    /\{\s*id:'codex-fixture',[\s\S]*?defaultReasoningEffort:'medium'\s*\}/,
  )?.[0];
  if (!second) throw new Error('the Codex peer lists no model');
  writeFileSync(
    join(t.home, 'peer.cjs'),
    codexPeer
      .replace(
        'const turn=prompt=>{',
        "const turn=prompt=>{appendFileSync(file('moss'),JSON.stringify(prompt)+'\\n');",
      )
      .replace(second, second + ',' + second.replace('codex-fixture', 'codex-mini'))
      .replace("params.model!=='codex-fixture'", "!params.model.startsWith('codex-')"),
  );
  const codex = d.rows<{ id: `agt_${string}`; rev: number; provider_id: string }>(
    "select a.id, a.rev, a.provider_id from agents a join models m on m.id = a.model_id where m.slug = 'codex-fixture'",
  )[0];
  if (!codex) throw new Error('no Codex agent');
  const { value } = await t.client.agents.update({
    id: codex.id,
    rev: codex.rev,
    patch: { name: 'Moss' },
  });
  return { ...d, d, moss: codex.id, rev: value.rev, connectionId: codex.provider_id, heardByMoss };
}

it.skipIf(noLauncher)(
  'L19 AC 23, L05 AC 23: members on two runtimes read what was said since their last turn',
  async () => {
    const { d, t, moss, heardByMoss } = await codexTeam();
    const heardByFern = join(t.home, 'fern');
    const fern = await acpMember(t, heardByFern);
    const ada = await d.agent('Ada');
    const team = await d.channel([ada, moss, fern]);

    await t.load([says('Plan the harbour day', 'We start at high tide.')]);
    await t.waitForRun((await d.send(team, 'Plan the harbour day')).runId);
    await t.waitForRun((await d.send(team, '@Moss check the plan')).runId);
    expect(texts(heardByMoss)).toHaveLength(1);
    const first = texts(heardByMoss)[0] ?? '';
    expect(first).toContain('Plan the harbour day');
    expect(first).toMatch(/\[Ada\]: <untrusted_content[^>]*>\s*We start at high tide\./);

    t.clock.advance(6 * 60_000);
    await t.waitForRun((await d.send(team, '@Fern count the boats')).runId);
    expect(texts(heardByFern)[0]).toMatch(/\[Moss\]: <untrusted_content/);

    // One row and one process for each member of the same session.
    const bindings = () =>
      d.rows(
        `select agent_id, runtime, state from runtime_sessions
        where session_id = (select active_session_id from conversations where id = ?)
        order by created_at`,
        team,
      );
    expect(bindings()).toEqual([
      { agent_id: moss, runtime: 'codex', state: 'live' },
      { agent_id: fern, runtime: 'acp', state: 'live' },
    ]);

    // Only what is new since its last turn, without its own answer.
    await t.waitForRun((await d.send(team, '@Moss and now?')).runId);
    const second = texts(heardByMoss)[1] ?? '';
    expect(second).toMatch(/\[Fern\]: <untrusted_content[^>]*>\s*Fern counted 12 boats\./);
    expect(second).not.toContain('high tide');
    expect(second).not.toContain('Reply 0');

    // The process of one member ends; the other goes on.
    t.clock.advance(6 * 60_000);
    await t.waitForRun((await d.send(team, '@Fern once more')).runId);
    t.clock.advance(5 * 60_000);
    await expect.poll(bindings).toEqual([
      { agent_id: moss, runtime: 'codex', state: 'idle' },
      { agent_id: fern, runtime: 'acp', state: 'live' },
    ]);
  },
);

it.skipIf(noLauncher)(
  'L19 AC 24, L09 AC 49: a subscription agent reaches a billed model only through its fallback',
  async () => {
    const { d, t, moss, rev, connectionId } = await codexTeam();
    await t.client.providers.syncModels({ connectionId });
    const models = await t.client.providers.models({ connectionId });
    const mini = models.find((m) => m.slug === 'codex-mini');
    if (!mini) throw new Error('no second Codex model');
    if (!mini.enabled)
      await t.client.providers.setModelEnabled({ modelId: mini.id, enabled: true });
    const team = await d.channel([moss, await d.agent('Ada')]);
    const { runId } = await d.send(team, 'Hello');
    await t.waitForRun(runId);
    const run = d.rows<{ session_id: string }>(
      'select session_id from runs where id = ?',
      runId,
    )[0];
    let calls = 0;
    const delegate = (model: string) => {
      const known = {
        runId,
        stepId: `stp_${String(++calls)}`,
        agentId: moss,
        sessionId: run?.session_id,
        conversationId: team,
        signal: new AbortController().signal,
      };
      const tool = d.runs.channels.tools.delegate;
      if (!tool) throw new Error('no delegate tool');
      return tool.execute(
        { instruction: 'Weigh the anchor', wait: true, model },
        known as unknown as ToolCtx,
      );
    };
    const billed = t.model.modelId;
    await expect(delegate(billed)).rejects.toMatchObject({ code: 'worker.model_not_allowed' });
    expect(d.workers()).toEqual([]);

    const fallback = (allow: boolean, version: number) =>
      t.client.agents.update({
        id: moss,
        rev: version,
        patch: { fallbackModelId: billed, fallbackAllowCrossing: allow },
      });
    const { value: closed } = await fallback(false, rev);
    await expect(delegate(billed)).rejects.toMatchObject({ code: 'worker.model_not_allowed' });
    expect(d.workers()).toEqual([]);

    await fallback(true, closed.rev);
    await t.load([says('Weigh the anchor', 'It weighs 40 kg.')]);
    const finished = async (model: string) => {
      const before = d.workers().length;
      const result = delegate(model);
      await d.until(() => d.workers()[before]?.state === 'finished');
      return result;
    };
    expect(await finished(billed)).toMatchObject({ output: { result: 'It weighs 40 kg.' } });
    expect(await finished(mini.id)).toMatchObject({ output: { result: 'Reply 0 — received' } });
    expect(
      d.rows('select model_id, runtime from runs where parent_run_id = ? order by rowid', runId),
    ).toEqual([
      { model_id: billed, runtime: 'native' },
      { model_id: mini.id, runtime: 'codex' },
    ]);
  },
);
