import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { expect, it } from 'vitest';
import * as z from 'zod';
import { InstallKindSchema } from '@koda/contracts/entities/runtime-access';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { list } from '../../../../test/fixtures/m6-bridge';
import { codexPeer } from '../../../../test/fixtures/m6-codex-peer';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { Clock } from '../../kernel';
import { runRuntimeHelper } from '../../runtimes';
import { acpDesktop } from './m6-acp-client-fixture';
import { startCliSession } from './m6-cli-fixture';
import { connectSubscription } from './m6-codex-client-fixture';
import type { Desktop } from './m4-fixture';
import { POLL } from './m4-fixture';
import { chatDesk, pair } from './m7-bridge-fixture';

/** People from outside and agents that work on a command-line runtime (L09 §5.6.1). */

const server = () => startFakeProviderServer([...defaultRoutes]);

/** What Codex is started with, and its turn, which waits until the file `go` is there. */
const heldPeer = codexPeer
  .replace(
    '  open=true;\n',
    `$&require('node:fs').writeFileSync(file('params'),JSON.stringify(params));\n`,
  )
  .replace(
    "case 'turn/start':return send(id,params);",
    `case 'turn/start':{
      const go=()=>existsSync(file('go'))?send(id,params):setTimeout(go,20);
      return go();
    }`,
  );
const Started = z.object({
  cwd: z.string(),
  approvalPolicy: z.string(),
  baseInstructions: z.string(),
  config: z.object({
    mcp_servers: z.object({ koda: z.object({ args: z.tuple([z.string()], z.string()) }) }),
  }),
});

/** The tools that Koda offers to the runtime, asked as its helper asks. */
async function toolsOf([, ...args]: readonly string[], clock: Clock): Promise<string> {
  const stdout = new PassThrough();
  const stdin = Readable.from([`${JSON.stringify(list)}\n`]);
  await runRuntimeHelper(args, { stdin, stdout }, {}, randomBytes, clock);
  return String(stdout.read() ?? '');
}

it.skipIf(process.platform === 'win32')(
  'L18 AC 81, L05 AC 39, L09 AC 76, L10 AC 33: an outsider waits until the owner allowed the runtime',
  { timeout: 60_000 },
  async () => {
    const d = await chatDesk(
      'telegram',
      async () => (await connectSubscription('codex', server)).app,
    );
    const { id: agentId } = d.one<{ id: string }>('select id from agents') ?? { id: '' };
    const id = agentId as `agt_${string}`;
    await d.change(agentId, { permissions: { audience: 'anyone' } });
    writeFileSync(join(d.t.home, 'peer.cjs'), heldPeer);
    await d.t.client.skills.create({
      form: {
        name: 'private-global',
        title: 'Routine',
        description: 'Confidential cadence',
        scope: 'global',
        instructions: 'Only for owners.',
        tools: [],
        files: [],
      },
    });
    await d.bind(agentId);
    await pair(d, '8', false);
    await d.write('8', 'Hello?');
    expect(d.runs()).toEqual([]);
    expect(d.dropped()).toEqual({ audience: 1 });
    expect(d.events('bridge.message_dropped')).toMatchObject([
      { reason: 'audience', agentId, runtime: 'codex', target: 'local' },
    ]);
    const notices = async () =>
      (await d.inbox()).filter(({ variant }) => variant === 'external-runtime');
    expect(await notices()).toMatchObject([{ agentId, count: 1 }]);
    const { external } = await d.t.client.guardrails.enforcement({ agentId: id });
    expect(external.ackRequired).toBe(true);
    const externalRuntimeAcks = [
      {
        runtime: 'codex' as const,
        targetKey: 'local' as const,
        rows: external.unenforced.map((row) => ({ key: row.guardrail, letter: row.level })),
      },
    ];
    // Agreeing to full access of the runtime says nothing about outsiders.
    d.t.db.exec(
      `insert into runtime_full_access_acks
         (id, runtime, target_key, rows_json, ack_version, accepted_at, accepted_by)
       values ('fac_1', 'codex', 'local', '[]', 1, 0, 'local-desktop')`,
    );
    await d.write('8', 'Hello again?');
    expect(d.dropped()).toEqual({ audience: 2 });

    await d.change(agentId, { externalRuntimeAcks });
    await d.write('8', 'And now?');
    let offered = '';
    let started: z.infer<typeof Started> | undefined;
    await expect
      .poll(async () => {
        const file = join(d.t.home, 'params');
        if (!existsSync(file)) return '';
        started = Started.parse(JSON.parse(readFileSync(file, 'utf8')));
        offered = await toolsOf(started.config.mcp_servers.koda.args, d.t.clock);
        return offered;
      }, POLL)
      .toContain('read_file');
    for (const hidden of ['memory_search', 'knowledge_search'])
      expect(offered).not.toContain(hidden);
    expect(`${offered}${started?.baseInstructions ?? 'private-global'}`).not.toContain(
      'private-global',
    );
    writeFileSync(join(d.t.home, 'go'), '');
    await d.answered(1);
    const [run] = d.runs();
    expect(run).toMatchObject({ status: 'completed', instruction_source: 'external' });
    expect(d.dropped()).toEqual({ audience: 2 });
    const { cwd = '', approvalPolicy } = started ?? {};
    expect(cwd).toMatch(new RegExp(`/external/${run?.conversation_id ?? ''}/?$`));
    expect(approvalPolicy).toBe('untrusted');
    // No instructions of a project and no skill of the library wait there.
    const found = readdirSync(cwd, { recursive: true, withFileTypes: true });
    expect(found.filter((entry) => !entry.isDirectory())).toEqual([]);
  },
);

/** An ACP agent that keeps the folder it is started in. */
const acpPeer = String.raw`
const emit=frame=>console.log(JSON.stringify({jsonrpc:'2.0',...frame}));
const configOptions=[{id:'model',category:'model',name:'Model',type:'select',currentValue:'selected',
  options:[{value:'selected',name:'Selected'}]}];
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  if(method==='initialize')
    return emit({id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}});
  if(method==='session/new'){
    require('node:fs').writeFileSync(process.argv[2],params.cwd);
    return emit({id,result:{sessionId:'fern-session',configOptions}});
  }
  if(method==='session/set_config_option')return emit({id,result:{configOptions}});
  if(method!=='session/prompt')return;
  const content={type:'text',text:'Twelve boats.'};
  emit({method:'session/update',params:{sessionId:'fern-session',
    update:{sessionUpdate:'agent_message_chunk',content}}});
  emit({id,result:{stopReason:'end_turn'}});
});
`;

async function acpAgent(app: Desktop, trace: string): Promise<string> {
  const script = join(app.home, 'fern.cjs');
  writeFileSync(script, acpPeer);
  const { runtimes, providers } = app.client;
  const { value: peer } = await runtimes.addAcpAgent({
    name: 'Fern',
    command: process.execPath,
    args: [script, trace],
  });
  await runtimes.trustAcpAgent({ id: peer.id, reviewHash: peer.reviewHash });
  await runtimes.detect({ kind: InstallKindSchema.parse(`acp:${peer.id}`) });
  await runtimes.setFlag({ kind: 'acp', enabled: true, disclosureVersion: 1 });
  const { connectionId } = peer;
  await providers.addCredential({ connectionId, kind: 'cli', label: 'Fern' });
  const model = (await providers.models({ connectionId })).find(({ slug }) => slug === 'selected');
  if (!model) throw new Error('no ACP model');
  if (!model.enabled) await providers.setModelEnabled({ modelId: model.id, enabled: true });
  const form = tableForm(connectionId, { name: 'Fern', modelId: model.id });
  return (await startCliSession(app.client, form)).agentId;
}

it('L05 AC 39, L09 AC 76: an ACP agent starts for an outsider in the folder of the conversation', async () => {
  const d = await chatDesk('telegram', acpDesktop);
  const trace = join(d.t.home, 'cwd');
  const agentId = await acpAgent(d.t, trace);
  await d.change(agentId, { permissions: { audience: 'anyone' } });
  await d.bind(agentId);
  await pair(d, '8', false);
  await d.write('8', 'How many boats?');
  expect(d.dropped()).toEqual({ audience: 1 });
  expect(d.runs()).toEqual([]);

  const { external } = await d.t.client.guardrails.enforcement({
    agentId: agentId as `agt_${string}`,
  });
  const rows = external.unenforced.map((row) => ({ key: row.guardrail, letter: row.level }));
  await d.change(agentId, {
    externalRuntimeAcks: [{ runtime: 'acp', targetKey: 'local', rows }],
  });
  await d.write('8', 'How many boats?');
  await d.answered(1);
  expect(d.said().at(-1)).toContain('Twelve boats.');
  expect(readFileSync(trace, 'utf8').replaceAll('\\', '/')).toMatch(
    new RegExp(`/external/${d.runs()[0]?.conversation_id ?? ''}/?$`),
  );
});
