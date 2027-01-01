import { clientPeer } from './m6-codex-copilot-peer';

export const codexPeer =
  clientPeer('0.178.0') +
  String.raw`
const {existsSync,mkdirSync,renameSync}=require('node:fs');
if(process.argv[2]!=='app-server')process.exit(1);
if(process.argv[3]==='--help')process.exit(0);
const lines=require('node:readline').createInterface({input:process.stdin});
const threadId='scripted-thread';
const emit=msg=>console.log(JSON.stringify(msg));
let initialized=false,open=false,seq=0;
function negotiate(method,params){
  const resume=method==='thread/resume';
  if(!initialized||open||params.model!=='codex-fixture'||
    typeof params.baseInstructions!=='string'||!params.baseInstructions.trim()||
    realpathSync(params.cwd)!==realpathSync(process.cwd())||
    Object.keys(params.config.mcp_servers).join()!=='koda'||
    params.approvalPolicy!=='untrusted'||params.sandbox!=='workspace-write'||
    (resume?params.threadId!==threadId:params.ephemeral!==false))process.exit(2);
  open=true;
  opened(method);
  if(resume&&existsSync(file('replace-root'))){
    const root=realpathSync(process.cwd());
    if(!root.startsWith(realpathSync(__dirname)+require('node:path').sep))process.exit(6);
    renameSync(root,root+'-original');
    mkdirSync(root);
    mark('root-replaced');
  }
  return {
    thread:{id:threadId},
    approvalPolicy:existsSync(file('change-approval'))?'never':'untrusted',
    sandbox:{type:existsSync(file('change-sandbox'))?'dangerFullAccess':'workspaceWrite'}
  };
}
function send(id,params){
  if(!open||params.threadId!==threadId||params.input.length!==1||
    params.input[0].type!=='text'||params.effort!=='medium')process.exit(3);
  const {text,usage}=turn(params.input[0].text);
  const turnId='turn-'+(++seq);
  const notify=(method,data)=>emit({method,params:{threadId,turnId,...data}});
  emit({id,result:{turn:{id:turnId}}});
  if(existsSync(file('sign-out'))){
    const error={message:'private diagnostics',codexErrorInfo:'unauthorized'};
    return notify('turn/completed',{turn:{id:turnId,status:'failed',error}});
  }
  notify('item/agentMessage/delta',{itemId:'answer',delta:text});
  notify('thread/tokenUsage/updated',{tokenUsage:{last:usage}});
  notify('turn/completed',{turn:{id:turnId,status:'completed'}});
}
lines.on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  const reply=result=>emit({id,result});
  switch(method){
    case 'initialize':return reply({userAgent:'fixture'});
    case 'initialized':initialized=true;return;
    case 'account/read':
      if(!initialized||params.refreshToken!==false)process.exit(4);
      mark('account');
      return reply({account:{type:'chatgpt',email:'codex@example.test'}});
    case 'model/list':
      mark('models');
      return reply({data:[{
        id:'codex-fixture',
        supportedReasoningEfforts:[{reasoningEffort:'medium'},{reasoningEffort:'high'}],
        defaultReasoningEffort:'medium'
      }]});
    case 'thread/start':
    case 'thread/resume':return reply(negotiate(method,params));
    case 'turn/start':return send(id,params);
    default:process.exit(5);
  }
});
`;
