import type { SshContainer } from '../ssh-container';

/**
 * Looks through every file of a container, and through the arguments of its programs, for values.
 * The values come through a pipe, so the search itself leaves none there. It prints only places.
 */
const SCAN = String.raw`
const fs=require('node:fs');const {join}=require('node:path');
const values=JSON.parse(fs.readFileSync(0,'utf8'));
const needles=values.flatMap((value)=>{
  const raw=Buffer.from(value);
  const cut=[0,1,2].map((n)=>{
    const text=Buffer.concat([Buffer.alloc(n),raw]).toString('base64');
    return Buffer.from(text.slice(Math.ceil(n*8/6),Math.floor((n+raw.length)*8/6)));
  });
  return [raw,Buffer.from(value,'utf16le'),Buffer.from(raw.toString('hex')),...cut];
});
const has=(bytes)=>needles.some((needle)=>bytes.includes(needle));
const most=Math.max(...needles.map((needle)=>needle.length));
const found=[];let files=0;
function file(path){
  const fd=fs.openSync(path,'r');const part=Buffer.alloc(1048576+most);let kept=0;files+=1;
  try{for(;;){
    const n=fs.readSync(fd,part,kept,1048576,null);if(!n)return false;
    if(has(part.subarray(0,kept+n)))return true;
    const end=kept+n;kept=Math.min(most,end);part.copyWithin(0,end-kept,end);
  }}finally{fs.closeSync(fd);}
}
const skip=new Set(['/proc','/sys','/dev']);
function walk(folder){
  for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
    const path=join(folder,entry.name);
    if(skip.has(path))continue;
    if(has(Buffer.from(path)))found.push('a name');
    if(entry.isDirectory())walk(path);
    else if(entry.isFile()){try{if(file(path))found.push(path);}catch(e){if(e.code!=='ENOENT')throw e;}}
  }
}
walk('/');
for(const pid of fs.readdirSync('/proc').filter((name)=>/^\d+$/.test(name)))
  try{if(has(fs.readFileSync('/proc/'+pid+'/cmdline')))found.push('the arguments of '+pid);}catch{}
console.log(JSON.stringify({files,found}));
`;

export async function placesOf(
  container: SshContainer,
  node: string,
  values: readonly string[],
): Promise<{ files: number; found: string[] }> {
  const out = await container.run([node, '-e', SCAN], { input: JSON.stringify(values) });
  return JSON.parse(out) as { files: number; found: string[] };
}
