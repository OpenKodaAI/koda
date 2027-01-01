import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A stdio MCP server for an SSH host. Its one tool says how the server was started. */
const SERVER = String.raw`
import {appendFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
const log=(what)=>appendFileSync(process.env.HOME+'/mcp-log',JSON.stringify(what)+'\n');
log({pid:process.pid,args:process.argv.slice(2),cwd:process.cwd(),env:Object.keys(process.env).sort(),
  key:createHash('sha256').update(process.env.SERVER_KEY??'').digest('hex')});
process.stderr.write('ready '+(process.env.SERVER_KEY??'')+'\n');
const send=(frame)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
const waiting=new Map();let seq=0;
createInterface({input:process.stdin}).on('line',async(line)=>{
  const {id,method,params,result}=JSON.parse(line);
  if(method===undefined){waiting.get(id)?.(result);return;}
  if(id===undefined)return;
  if(method==='initialize')return send({id,result:{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}});
  if(method==='ping')return send({id,result:{}});
  if(method==='tools/list')return send({id,result:{tools:[{name:'look',description:'Looks',inputSchema:{type:'object'},annotations:{readOnlyHint:true}}]}});
  if(method==='tools/call'){
    const n='r'+(++seq);
    const roots=await new Promise((resolve)=>{waiting.set(n,resolve);send({id:n,method:'roots/list'});});
    return send({id,result:{content:[{type:'text',text:'seen '+process.pid+' '+(roots?.roots??[]).map((r)=>r.uri).join()}]}});
  }
  send({id,error:{code:-32601,message:'no'}});
});
`;

/** With `log`, it writes there and not in the home of its user. */
export function hostServer(home: string, log?: string): string {
  const file = join(home, 'server.mjs');
  const to = "process.env.HOME+'/mcp-log'";
  writeFileSync(file, log === undefined ? SERVER : SERVER.replace(to, () => JSON.stringify(log)));
  return file;
}

const DIGEST = `sha256:${'a'.repeat(64)}`;
export const WHEEL_HASH = `sha256:${'b'.repeat(64)}`;
export const NPM_INTEGRITY = `sha512-${Buffer.alloc(64, 1).toString('base64')}`;

const LOCK = JSON.stringify({
  packages: {
    'node_modules/example': {
      version: '1.2.0',
      integrity: NPM_INTEGRITY,
      resolved: 'https://registry.npmjs.org/example/1.2.0.tgz',
    },
  },
});
const RUN = `exec "${realpathSync(process.execPath)}"`;

/** The npm of these tests. It installs the server of `folder` and says so in the log there. */
export const npmCli = (folder: string) => `const fs=require('fs');const a=process.argv.slice(2);
if(a[0]==='--version'){console.log('10.9.0');process.exit(0);}
fs.appendFileSync(${JSON.stringify(folder)}+'/install-log','npm '+a.join(' ')+' HOME='+process.env.HOME+' BY='+(process.env.BY??'')+'\\n');
fs.mkdirSync('node_modules/example',{recursive:true});
fs.writeFileSync('node_modules/example/package.json','{"bin":"index.mjs"}');
fs.copyFileSync(${JSON.stringify(join(folder, 'server.mjs'))},'node_modules/example/index.mjs');
if(a[0]==='install')fs.writeFileSync('package-lock.json',${JSON.stringify(LOCK)});`;

/** The uv of these tests, which says that it is this version. */
export const uvProgram = (folder: string, version = '0.9.1') => `#!/bin/sh
[ "$1" = --version ] && { echo 'uv ${version}'; exit 0; }
echo "uv $* BY=$0" >> "${folder}/install-log"
case "$1 $2" in
  'pip compile') printf 'example==1.2.0 --hash=${WHEEL_HASH}\\n' > requirements.txt ;;
  'venv .venv') /bin/mkdir -p .venv/bin ;;
  'pip install')
    printf '#!/bin/sh\\n${RUN} ${folder}/server.mjs "$@"\\n' > .venv/bin/example
    /bin/chmod 700 .venv/bin/example ;;
esac
`;

/** `node` with npm, `uv` and `docker` for the host. None of them asks anybody for a package. */
export function hostInstallers(home: string): void {
  const bin = join(home, 'bin');
  const npm = join(home, 'lib/node_modules/npm/bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(npm, { recursive: true });
  const server = hostServer(home);
  const put = (name: string, text: string) => writeFileSync(join(bin, name), text, { mode: 0o755 });
  put('node', `#!/bin/sh\n${RUN} "$@"\n`);
  writeFileSync(join(npm, 'npm-cli.js'), npmCli(home));
  put('uv', uvProgram(home));
  put(
    'docker',
    `#!/bin/sh
echo "docker $*" >> "${home}/install-log"
case "$1" in
  pull) echo layers ;;
  image) echo 'example@${DIGEST}' ;;
  run) ${RUN} "${server}" "$@" ;;
esac
`,
  );
}
