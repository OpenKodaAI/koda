import { createRoot } from 'react-dom/client';
import { SrcdocFrame } from '@/components/frames';
import { createAppBridge } from '@/features/chat/components/blocks/mcp/app-bridge';

const html = `<button>Wait</button><output></output>
<script>
const button=document.querySelector('button'), out=document.querySelector('output');
let frameToken;
const post=(method,params,id)=>parent.postMessage({jsonrpc:'2.0',id,frameToken,method,params},'*');
addEventListener('message',({data})=>{
 if(data.method==='koda/frame'){
   frameToken=data.frameToken;
   post('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'widget',version:'1.0'},appCapabilities:{}},1);
 }else if(data.id===1&&data.result){
   button.textContent='Ready';
 }else if(data.id===2){
   out.textContent=data.error?'refused':'accepted';
 }
});
button.onclick=()=>post('tools/call',{name:'echo',arguments:{}},2);
fetch('https://undeclared.invalid/').catch(()=>out.textContent='blocked');
</script>`;
const root = document.querySelector('main');
let calls = 0;
const bridge = createAppBridge(
  [],
  async () => {
    root.dataset.calls = String(++calls);
    return { content: [] };
  },
  () => {},
  () => {},
);
const read = async () => ({ bytes: btoa(html), totalBytes: html.length, mime: 'text/html' });
createRoot(root).render(
  <SrcdocFrame
    title="Widget"
    blobId="fixture"
    read={read}
    fallback={null}
    mcp={bridge}
    phone={new URLSearchParams(location.search).has('phone')}
  />,
);
