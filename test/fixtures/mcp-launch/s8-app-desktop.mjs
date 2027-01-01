export const html = `<main>SDK widget</main>
<button id="review">Review link</button><button id="other">Foreign</button><button id="commit">Save</button>
<button id="hold">Hold</button><output id="down"></output><output id="repeat"></output><output id="up"></output>
<output id="initial"></output><output id="link"></output><output id="foreign"></output>
<output id="save"></output><output id="replay"></output>
<script>
const element = id => document.getElementById(id);
let frameToken;
const send = (id, method, params) => parent.postMessage({jsonrpc:'2.0', id, frameToken, method, params}, '*');
const call = (id, name) => send(id, 'tools/call', {name, arguments:{}});
addEventListener('message', ({source, data}) => {
  if (source !== parent) return;
  if (data.method === 'koda/frame') {
    frameToken = data.frameToken;
    send('init', 'ui/initialize', {
      protocolVersion:'2026-01-26', appInfo:{name:'widget',version:'1.0'}, appCapabilities:{}
    });
  } else if (data.id === 'init' && data.result) {
    call('initial', 'save');
  } else if (data.id === 'link') {
    element('link').textContent = data.result?.isError ? 'cancelled' : 'opened';
  } else if (element(data.id)) {
    element(data.id).textContent = data.error?.message ?? JSON.stringify(data.result);
  }
});
element('hold').onkeydown = event => call(event.repeat ? 'repeat' : 'down','mcp__other__save');
element('hold').onclick = () => call('up','mcp__other__save');
element('review').onclick = () => send('link','ui/open-link',{url:'https://allowed.test/details'});
element('other').onclick = () => call('foreign','mcp__other__save');
element('commit').onclick = () => {
  call('save','save');
  call('replay','save');
};
</script>`;
