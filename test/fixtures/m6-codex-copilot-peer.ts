/** Persist only the index of a known synthetic prompt, never a frame or launch argument. */
export function clientPeer(version: string) {
  return String.raw`
const {appendFileSync,realpathSync}=require('node:fs');
const {join}=require('node:path');
const file=name=>join(__dirname,name);
const mark=name=>appendFileSync(file('trace'),name+'\n');
const opened=method=>{
  mark(method);
  appendFileSync(file('children'),process.pid+'\n');
};
if(process.argv[2]==='--version'){
  console.log('${version}');
  process.exit(0);
}
const turn=prompt=>{
  const index=['Check the café','Continue with résumé'].indexOf(prompt)+1;
  mark('turn-'+index);
  return {
    text:'Reply '+index+' — received',
    usage:{inputTokens:10+index,outputTokens:2+index}
  };
};
`;
}
