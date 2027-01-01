import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The fake CLIs of L28 for a host (S18): one Node program that is `claude` or `codex`. A line
 * `DO [...]` in a message says what the CLI does in that turn, and its answer is what came of it.
 * It writes each start with its arguments and the names of its variables to `~/cli-log`.
 */
export const HOST_CLI = String.raw`
import {appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {homedir} from 'node:os';
const [,,kind,...args]=process.argv;
const home=kind==='codex'?(process.env.CODEX_HOME??homedir()+'/.codex'):(process.env.CLAUDE_CONFIG_DIR??homedir()+'/.claude');
const base=process.env.FAKE_CLI_HOME??homedir();
const note=(what)=>appendFileSync(base+'/cli-log',JSON.stringify({kind,pid:process.pid,...what})+'\n');
const signedIn=()=>existsSync(home+'/signed-in');
const emit=(frame)=>process.stdout.write(JSON.stringify(frame)+'\n');
const flag=(name)=>args[args.indexOf(name)+1];
const sleep=(ms)=>new Promise((resolve)=>setTimeout(resolve,ms));
const versions={claude:'2.1.351 (Claude Code)',codex:'codex-cli 0.178.0'};
const login=()=>{
  const server=createServer((request,answer)=>{
    answer.end('signed in',()=>{mkdirSync(home,{recursive:true});writeFileSync(home+'/signed-in','');server.close();process.exit(0);});
  });
  server.listen(1455,'127.0.0.1');
};
/** An MCP server of its config, as a real CLI starts it: at the beginning, for the whole session. */
async function mcp(entry){
  if(!entry)return null;
  const child=spawn(entry.command,entry.args,{stdio:['pipe','pipe','inherit']});
  const waiting=new Map();
  let seq=0,gone=false;
  const fail=()=>{gone=true;for(const done of waiting.values())done({error:'gone'});waiting.clear();};
  child.on('error',fail);child.on('exit',fail);child.stdin.on('error',()=>{});
  createInterface({input:child.stdout}).on('line',(line)=>{const m=JSON.parse(line);waiting.get(m.id)?.(m);waiting.delete(m.id);});
  const ask=(method,params)=>gone?Promise.resolve({error:'gone'}):new Promise((resolve)=>{const id=++seq;waiting.set(id,resolve);child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
  await ask('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fake',version:'1'}});
  const {result}=await ask('tools/list',{});
  return {
    tools:(result?.tools??[]).map((tool)=>tool.name),
    async call(name,input){
      const {result,error}=await ask('tools/call',{name,arguments:input});
      return error?'error':(result.isError?'refused: ':'')+result.content[0].text;
    },
  };
}
function hook(entry,tool,input,id){
  return new Promise((resolve)=>{
    const child=spawn(entry.command,entry.args,{stdio:['pipe','pipe','inherit']});
    let out='';
    child.stdout.on('data',(chunk)=>out+=chunk);
    child.on('error',()=>resolve('deny'));
    child.on('close',()=>{try{resolve(JSON.parse(out).hookSpecificOutput.permissionDecision);}catch{resolve('deny');}});
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify({hook_event_name:'PreToolUse',tool_name:tool,tool_input:input,tool_use_id:id}));
  });
}
async function act(text,{server,decide}){
  const found=/^DO (\[.*\])$/m.exec(text);
  const said=[];
  for(const step of found?JSON.parse(found[1]):[]){
    if(step.tools)said.push(server?server.tools:'no server');
    if(step.call)said.push(server?await server.call(step.call,step.with??{}):'no server');
    if(step.use)said.push(await decide(step.use,step.with??{}));
    if(step.sleep)await sleep(step.sleep);
    if(step.write)writeFileSync(step.write,'by the cli');
    if(step.exit!==undefined)process.exit(step.exit);
  }
  return found?JSON.stringify(said):'hello from the host';
}
async function claude(){
  const config=JSON.parse(readFileSync(flag('--mcp-config'),'utf8')).mcpServers;
  const settings=JSON.parse(readFileSync(flag('--settings'),'utf8'));
  const prompt=readFileSync(flag('--append-system-prompt-file'),'utf8');
  const session=args.includes('--resume')?flag('--resume'):flag('--session-id');
  note({start:args,env:Object.keys(process.env).sort(),config,settings,prompt:prompt.length>0,session,mode:flag('--permission-mode'),cwd:process.cwd()});
  const server=await mcp(config.koda);
  const pre=settings.hooks?.PreToolUse[0].hooks[0];
  let calls=0;
  const decide=async(tool,input)=>{
    if(!pre)return 'no hook';
    const id='call-'+(++calls);
    const first=await hook(pre,tool,input,id);
    if(first!=='ask')return first;
    return JSON.parse(await server.call('approve',{tool_name:tool,input,tool_use_id:id})).behavior;
  };
  for await(const line of createInterface({input:process.stdin})){
    const frame=JSON.parse(line);
    if(frame.type!=='user')continue;
    const {content}=frame.message;
    note({turn:String(content).slice(-400)});
    const text=await act(typeof content==='string'?content:content.map((part)=>part.text??'').join('\n'),{server,decide});
    const cost=/COST ([0-9.]+)/.exec(JSON.stringify(content))?.[1]??0.01;
    emit({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text}}});
    emit({type:'result',subtype:'success',is_error:false,total_cost_usd:Number(cost),usage:{input_tokens:12,output_tokens:2}});
  }
}
async function codex(){
  note({start:args,env:Object.keys(process.env).sort(),cwd:process.cwd()});
  let server=null,seq=0,threadId='';
  const answers=new Map();
  const notify=(turnId,method,data)=>emit({method,params:{threadId,turnId,...data}});
  for await(const line of createInterface({input:process.stdin})){
    const {id,method,params,result}=JSON.parse(line);
    if(!method){answers.get(id)?.(result.decision);continue;}
    const reply=(value)=>emit({id,result:value});
    switch(method){
      case 'initialize':reply({userAgent:'fake'});break;
      case 'account/read':reply({account:signedIn()?{type:'chatgpt',email:'fake@example.test'}:null});break;
      case 'account/rateLimits/read':reply({rateLimits:{}});break;
      case 'model/list':reply({data:[{id:'codex-fixture',supportedReasoningEfforts:[{reasoningEffort:'medium'}],defaultReasoningEffort:'medium'}]});break;
      case 'thread/start':case 'thread/resume':{
        threadId=params.threadId??'thread-'+process.pid;
        note({thread:params,session:threadId});
        server=await mcp(params.config.mcp_servers.koda);
        reply({thread:{id:threadId},approvalPolicy:params.approvalPolicy,sandbox:{type:params.sandbox==='read-only'?'readOnly':'workspaceWrite'}});
        break;
      }
      case 'turn/start':{
        const turnId='turn-'+(++seq);
        reply({turn:{id:turnId}});
        void act(params.input[0].text,{server,decide:(tool,input)=>new Promise((resolve)=>{
          const ask='ask-'+(++seq);
          answers.set(ask,resolve);
          emit({id:ask,method:'item/'+tool+'/requestApproval',params:{threadId,turnId,itemId:ask,...input}});
        })}).then((text)=>{
          notify(turnId,'item/agentMessage/delta',{itemId:'answer',delta:text});
          notify(turnId,'thread/tokenUsage/updated',{tokenUsage:{last:{inputTokens:12,outputTokens:2,totalTokens:14,cachedInputTokens:0,reasoningOutputTokens:0}}});
          notify(turnId,'turn/completed',{turn:{id:turnId,status:'completed'}});
        });
        break;
      }
      default:if(id!==undefined)reply({});
    }
  }
}
if(args[0]==='--version')console.log(versions[kind]);
else if(args[0]==='--help')console.log('--effort --permission-prompt-tool auth status');
else if(args[0]==='app-server'&&args[1]==='--help')process.exit(0);
else if(args[0]==='login'||args[1]==='login')login();
else if(args[0]==='auth')console.log(JSON.stringify(signedIn()?{loggedIn:true,email:'fake@example.test'}:{loggedIn:false}));
else await (kind==='codex'?codex():claude());
`;

/** The program that a user finds under its name. Its interpreter is named, as for a real one. */
export const hostCliScript = (node: string, module: string, kind: 'claude' | 'codex') =>
  `FAKE_CLI_HOME=$(dirname '${module}'); export FAKE_CLI_HOME\nexec '${node}' '${module}' ${kind} "$@"`;

/** Before the first look at a fake host: nothing there may find a real CLI of this computer. */
export function onlyFakes(home: string, put: (name: string, script: string) => void): void {
  // A login shell reads this last, and takes the path of `/etc/profile` away.
  const path = `PATH='${home}/bin:/usr/bin:/bin'; export PATH\n`;
  for (const name of ['.profile', '.bash_profile', '.zprofile'])
    writeFileSync(join(home, name), path);
  const module = join(home, 'cli.mjs');
  writeFileSync(module, HOST_CLI);
  for (const kind of ['claude', 'codex'] as const) {
    put(kind, hostCliScript(process.execPath, module, kind));
    const found = execFileSync('/bin/sh', ['-lc', `command -v ${kind}`], {
      env: { HOME: home, PATH: process.env['PATH'] ?? '/usr/bin:/bin' },
    });
    if (found.toString().trim() !== join(home, 'bin', kind))
      throw new Error(`The host of this test would run a real ${kind}`);
  }
}

/** The browser that a person signs in with. */
export const visit = async (url: string) => (await fetch(url)).text();
