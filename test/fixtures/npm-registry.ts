import { createHash, randomBytes } from 'node:crypto';
import { tarGz } from '../../scripts/host-bundle/archive';
import { makeCertificate } from '../../src/core/remote/certificate';
import type { SshContainer } from '../ssh-container';
import { place } from './host-bundle';

/**
 * The registry of npm for a container that has no network: one package under the real name, with a
 * certificate that only the npm of a test trusts. The npm there is the real one.
 */

const NAME = 'example';
const VERSION = '1.2.0';
const HOST = 'registry.npmjs.org';
const TARBALL = `/${NAME}/-/${NAME}-${VERSION}.tgz`;

/** The file that the install script of the package leaves. */
export const SCRIPT_RAN = '/tmp/koda-script-ran';

/** What the server of the package says about how it was started. */
const SERVER = `#!/usr/bin/env node
const {createInterface}=require('node:readline');
const send=(frame)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\\n');
createInterface({input:process.stdin}).on('line',(line)=>{
  const {id,method}=JSON.parse(line);
  if(id===undefined||method===undefined)return;
  if(method==='initialize')return send({id,result:{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'${NAME}',version:'${VERSION}'}}});
  if(method==='ping')return send({id,result:{}});
  if(method==='tools/list')return send({id,result:{tools:[{name:'look',description:'Looks',inputSchema:{type:'object'},annotations:{readOnlyHint:true}}]}});
  if(method==='tools/call')return send({id,result:{content:[{type:'text',text:process.execPath+' '+process.version+' parent '+process.ppid}]}});
  send({id,error:{code:-32601,message:'no'}});
});
`;

const REGISTRY = `const {createServer}=require('node:https');const fs=require('node:fs');
const at=(name)=>'/srv/registry/'+name;
createServer({key:fs.readFileSync(at('key.pem')),cert:fs.readFileSync(at('cert.pem'))},(req,res)=>{
  fs.appendFileSync(at('log'),req.method+' '+req.url+'\\n');
  const file={'/${NAME}':'package.json','${TARBALL}':'package.tgz'}[req.url.split('?')[0]];
  if(!file){res.statusCode=404;return res.end('{}');}
  res.end(fs.readFileSync(at(file)));
}).listen(443,'127.0.0.1',()=>fs.writeFileSync(at('ready'),''));
`;

export async function npmRegistry(container: SshContainer, now: number) {
  const manifest = { name: NAME, version: VERSION, bin: { [NAME]: 'index.cjs' } };
  // A package may ask for a script of its own. The review installs without it.
  const scripts = { install: `touch ${SCRIPT_RAN}` };
  const file = (path: string, text: string) => ({
    ...{ path: `package/${path}`, data: Buffer.from(text), executable: path.endsWith('.cjs') },
  });
  const archive = tarGz(
    [file('package.json', JSON.stringify({ ...manifest, scripts })), file('index.cjs', SERVER)],
    0,
  );
  const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
  const dist = {
    ...{ tarball: `https://${HOST}${TARBALL}`, integrity },
    shasum: createHash('sha1').update(archive).digest('hex'),
  };
  const { key, cert } = await makeCertificate(HOST, now, randomBytes);
  const files = {
    'server.cjs': REGISTRY,
    'cert.pem': cert,
    'package.tgz': archive,
    'package.json': JSON.stringify({
      ...{ name: NAME, 'dist-tags': { latest: VERSION } },
      versions: { [VERSION]: { ...manifest, hasInstallScript: true, dist } },
    }),
  };
  for (const [name, content] of Object.entries(files))
    await place(container, `/srv/registry/${name}`, content);
  await place(container, '/srv/registry/key.pem', key, '600');
  await container.run(['sh', '-c', `echo '127.0.0.1 ${HOST}' >> /etc/hosts`]);
  return {
    name: NAME,
    version: VERSION,
    integrity,
    /** It runs with this Node, and the npm beside that Node trusts it. */
    async open(node: string) {
      const npm = node.replace(/bin\/node$/, 'lib/node_modules/npm/npmrc');
      await place(container, npm, 'cafile=/srv/registry/cert.pem\n');
      const start = `setsid "$1" /srv/registry/server.cjs > /srv/registry/errors 2>&1 < /dev/null &
i=0
while [ ! -e /srv/registry/ready ]; do i=$((i + 1)); [ $i -lt 100 ] || { cat /srv/registry/errors >&2; exit 1; }; sleep 0.1; done`;
      await container.run(['sh', '-c', start, 'start', node]);
    },
    asked: async () =>
      (await container.run(['cat', '/srv/registry/log'])).split('\n').filter(Boolean),
  };
}
