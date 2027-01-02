import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { listed } from './m4-knowledge-fixture';
import { claudeDesktop, connectClaude } from './m6-cli-fixture';
import { isWork, outline } from './work-rows-fixture';

/** The rows of a runtime that runs its tools itself (L08 §9.1, L05 §5.3). */

/** A CLI that says something, works, and waits for a file before a call ends. */
const peer = `
import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
const emit=(frame)=>console.log(JSON.stringify(frame));
const part=(type,text)=>emit({type:'stream_event',event:{type:'content_block_delta',index:0,
  delta:type==='thinking'?{type:'thinking_delta',thinking:text}:{type:'text_delta',text}}});
const use=(id,name)=>emit({type:'assistant',message:{content:[{type:'tool_use',id,name,input:{command:'ls notes',stdin:'private-argument'}}]}});
const result=(id,is_error)=>emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,is_error}]}});
for await (const line of createInterface({input:process.stdin})) {
 if(JSON.parse(line).type!=='user')continue;
 part('thinking','What is here?');
 part('text','I look.');
 use('one','Bash');
 while(!existsSync(new URL('go',import.meta.url)))await sleep(20);
 result('one',false);
 use('two','Bash');result('two',true);
 part('text','That is all.');
 emit({type:'result',subtype:'success',is_error:false,total_cost_usd:0,usage:{input_tokens:12,output_tokens:2}});
}
`;

// The CLI of the fixture is a script with a shebang.
it.skipIf(process.platform === 'win32')(
  'L08 AC 17: the tools of a CLI are rows of the reply, from the start of each',
  async () => {
    const app = await claudeDesktop(() => startFakeProviderServer([listed, ...defaultRoutes]))();
    const { client, conversationId } = await connectClaude(app);
    writeFileSync(join(app.home, 'peer.mjs'), peer);
    const { value } = await client.sessions.send({
      conversationId,
      text: 'go on',
      delivery: 'queue',
      uploadIds: [],
    });
    const blocks = async () =>
      (await client.messages.list({ conversationId, limit: 50 })).items.flatMap((message) =>
        message.author.kind === 'agent' ? message.blocks : [],
      );
    await vi.waitFor(async () => {
      expect(outline(await blocks())).toEqual([['think:done'], 'text', ['run:running']]);
    }, 60_000);
    writeFileSync(join(app.home, 'go'), '');
    await app.waitForRun(value.runId);
    const all = await blocks();
    expect(outline(all)).toEqual([['think:done'], 'text', ['run:done', 'run:failed'], 'text']);
    const [, group] = all.filter(isWork);
    expect(group).toMatchObject({
      status: 'done',
      calls: [
        { label: 'Bash', labelKey: 'tool.label.ran', target: 'ls notes', status: 'done' },
        { status: 'failed', output: 'runtime.tool_failed' },
      ],
    });
    // The rows are the calls of the log. They name the command, and no other argument of the CLI.
    expect(group?.calls.map(({ id }) => id)).toEqual(
      app.db.prepare('SELECT step_id FROM tool_calls ORDER BY rowid').pluck().all(),
    );
    expect(JSON.stringify(all)).not.toContain('private-argument');
  },
);
