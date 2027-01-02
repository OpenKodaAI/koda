import { clientPeer } from './m6-codex-copilot-peer';

/**
 * A stand-in for Codex whose turn asks Koda for each line of the message, one after the other:
 * `run <command>` as Codex asks for a command (wrapped in the login shell of the person), `edit
 * <file>` for a change of a file. It writes each answer to `answers` and the policy of each thread
 * to `policies`. Like the program, it asks nothing of what its sandbox lets it do on its own.
 */
export const askingCodexPeer =
  clientPeer('0.178.0') +
  String.raw`
if(process.argv[2]!=='app-server')process.exit(1);
if(process.argv[3]==='--help')process.exit(0);
const threadId='asking-thread';
const emit=msg=>console.log(JSON.stringify(msg));
const note=(name,value)=>appendFileSync(file(name),JSON.stringify(value)+'\n');
const answers=new Map();
let seq=0,asked=1000;
const ask=(method,params)=>new Promise(resolve=>{
  const id=++asked;
  answers.set(id,resolve);
  emit({id,method,params});
});
function open(method,params){
  opened(method);
  note('policies',[params.approvalPolicy,params.sandbox]);
  return {
    thread:{id:threadId},
    approvalPolicy:params.approvalPolicy,
    sandbox:{type:params.sandbox==='read-only'?'readOnly':'workspaceWrite'}
  };
}
async function work(id,{input}){
  const turnId='turn-'+(++seq);
  emit({id,result:{turn:{id:turnId}}});
  const at={threadId,turnId};
  for(const [n,line] of input[0].text.split('\n').entries()){
    const [verb,...rest]=line.split(' ');
    const itemId=turnId+'-item-'+n, what=rest.join(' ');
    const {decision}=verb==='edit'
      ? await ask('item/fileChange/requestApproval',{...at,itemId})
      : await ask('item/commandExecution/requestApproval',
          {...at,itemId,command:"/bin/zsh -lc '"+what+"'",cwd:process.cwd()});
    note('answers',[line,decision]);
  }
  const notify=(method,data)=>emit({method,params:{...at,...data}});
  notify('item/agentMessage/delta',{itemId:'answer',delta:'Done.'});
  notify('thread/tokenUsage/updated',{tokenUsage:{last:{inputTokens:10,outputTokens:2}}});
  notify('turn/completed',{turn:{id:turnId,status:'completed'}});
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params,result}=JSON.parse(line);
  if(method===undefined)return answers.get(id)?.(result);
  const reply=value=>emit({id,result:value});
  if(method==='initialize')return reply({userAgent:'fixture'});
  if(method==='account/read')return reply({account:{type:'chatgpt',email:'codex@example.test'}});
  if(method==='model/list')return reply({data:[{
    id:'codex-fixture',
    supportedReasoningEfforts:[{reasoningEffort:'medium'},{reasoningEffort:'high'}],
    defaultReasoningEffort:'medium'
  }]});
  if(method==='thread/start'||method==='thread/resume')return reply(open(method,params));
  if(method==='turn/start')return void work(id,params);
  if(method==='turn/interrupt'){
    reply({});
    emit({method:'turn/completed',params:{threadId,turn:{id:params.turnId,status:'interrupted'}}});
  }
});
`;
