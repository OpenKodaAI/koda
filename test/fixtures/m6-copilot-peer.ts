import { clientPeer } from './m6-codex-copilot-peer';

export function copilotPeer(mode: 'adapter' | 'client' | 'probe') {
  return (
    clientPeer('1.0.128') +
    String.raw`
const mode='${mode}';
const server=require('node:net').createServer(socket=>{
  let data=Buffer.alloc(0),sessionId;
  const reply=payload=>{
    const body=JSON.stringify({jsonrpc:'2.0',...payload});
    socket.write('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);
  };
  function handle({id,method,params}){
    if(method==='connect'){
      if(!params.token||params.token!==process.env.COPILOT_CONNECTION_TOKEN||
        !process.argv.includes('--headless')||process.argv.includes(params.token))process.exit(1);
      return reply({id,result:{protocolVersion:4}});
    }
    if(method==='ping')return reply({id,result:{message:'pong'}});
    if(method==='auth.getStatus'){
      mark('account');
      return reply({id,result:{isAuthenticated:true,login:'test'}});
    }
    if(method==='models.list'){
      mark('models');
      return reply({id,result:{models:[{
        id:mode==='probe'?'model':'copilot-fixture',
        supportedReasoningEfforts:['medium','high'],defaultReasoningEffort:'medium'
      }]}});
    }
    if(mode==='probe'&&method.startsWith('session.'))process.exit(2);
    if(method==='session.create'){
      sessionId=params.sessionId;
      const once=mode==='adapter'&&process.cwd()!==process.env.HOME;
      if(Object.keys(params.mcp.servers).join()!==(once?'':'koda')||
        params.enableConfigDiscovery!==false)process.exit(3);
      if(once&&params.tools.availableTools.length)process.exit(4);
      if(mode==='client'){
        if(params.model!=='copilot-fixture'||params.inference.reasoningEffort!=='medium'||
          realpathSync(params.workingDirectory)!==realpathSync(process.cwd()))process.exit(5);
        opened('session.create');
      }
      return reply({id,result:{sessionId}});
    }
    if(method==='session.send'){
      if(!sessionId||params.sessionId!==sessionId)process.exit(6);
      const event=(type,data)=>reply({method:'session.event',params:{sessionId,event:{type,data}}});
      reply({id,result:{messageId:'m'}});
      if(mode==='client'){
        const {text,usage}=turn(params.prompt);
        if(require('node:fs').existsSync(file('sign-out')))
          return event('session.error',{errorType:'authentication',message:'private diagnostics'});
        event('assistant.message_delta',{deltaContent:text});
        event('assistant.usage',{model:'copilot-fixture',...usage});
      }else event('assistant.message_delta',{deltaContent:'hello'});
      return event('session.idle',{});
    }
    if(method==='session.delete')require('node:fs').writeFileSync(file('removed'),'ok');
    if(id!==undefined)reply({id,result:{success:true}});
  }
  socket.on('data',chunk=>{
    data=Buffer.concat([data,chunk]);
    for(;;){
      const split=data.indexOf('\r\n\r\n');
      if(split<0)return;
      const length=Number(/Content-Length: (\d+)/i.exec(data.toString('ascii',0,split))[1]);
      const end=split+4+length;
      if(data.length<end)return;
      handle(JSON.parse(data.toString('utf8',split+4,end)));
      data=data.subarray(end);
    }
  });
});
server.listen(0,'127.0.0.1',()=>console.log('listening on port '+server.address().port));
`
  );
}
