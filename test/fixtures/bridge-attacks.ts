/** Programs of a container for the attacks on the bridge of a host (L24b AC 22, 80, 89). */

/** Notes each mode that a key file had, from the moment it was there. */
export const MODES = `
const fs=require('fs');const path=require('path');const [,,root,out]=process.argv;const seen=new Set();
const look=()=>{let list=[];try{list=fs.readdirSync(root);}catch{}
  for(const id of list)for(const name of ['bridge.token','mcp.json','settings.json','instructions.txt'])try{
    const at=path.join(root,id,name);const mode=(fs.statSync(at).mode&0o777).toString(8);
    if(!seen.has(name+mode)){seen.add(name+mode);fs.appendFileSync(out,name+' '+mode+'\\n');}}catch{}
  setImmediate(look);};
fs.writeFileSync(out,'');look();
`;

/** Carries each connection on to a port and keeps what its client said, one after another. */
export const RELAY = `
const net=require('net');const fs=require('fs');const [,,from,to,out]=process.argv;
net.createServer((a)=>{const b=net.connect(+to,'127.0.0.1');const said=[];
  a.on('data',(chunk)=>said.push(chunk));a.on('close',()=>fs.appendFileSync(out,Buffer.concat(said)));
  a.pipe(b).pipe(a);
  a.on('error',()=>b.destroy());b.on('error',()=>a.destroy());
}).listen(+from,'127.0.0.1');
`;

/** Says the bytes of a file to a port again, and prints the answer. */
export const REPLAY = `
const net=require('net');const fs=require('fs');const [,,to,file]=process.argv;
const s=net.connect(+to,'127.0.0.1');s.pipe(process.stdout);s.on('error',()=>{});s.write(fs.readFileSync(file));
setTimeout(()=>s.destroy(),3000);
`;

/** Fifty bad requests each second. Prints how many of each status came back. */
export const FLOOD = `
const net=require('net');const [,,to,seconds]=process.argv;const said={};let left=0;
const one=()=>{left++;const s=net.connect(+to,'127.0.0.1');let out='';
  s.on('data',(c)=>out+=c);s.on('error',()=>{});
  s.on('close',()=>{const code=out.split(' ')[1]||'none';said[code]=(said[code]||0)+1;if(--left===0&&over)console.log(JSON.stringify(said));});
  s.write('POST /mcp HTTP/1.1\\r\\nHost: x\\r\\nContent-Length: 2\\r\\n\\r\\n{}');};
let over=false;let n=0;const t=setInterval(()=>{one();if(++n>=50*seconds){over=true;clearInterval(t);}},20);
`;

/** A listener on the port of a bridge that has no key. It keeps all that it hears. */
export const IMPOSTOR = `
const http=require('http');const fs=require('fs');const [,,port,out]=process.argv;
http.createServer((request,answer)=>{let body='';request.on('data',(c)=>body+=c).on('end',()=>{
  fs.appendFileSync(out,request.url+' '+body+'\\n');
  answer.setHeader('content-type','application/json');
  answer.end(JSON.stringify({nonceS:Buffer.alloc(32,1).toString('base64url'),proofS:Buffer.alloc(32,2).toString('base64url')}));});
}).listen(+port,'127.0.0.1',()=>fs.writeFileSync(out,''));
`;
