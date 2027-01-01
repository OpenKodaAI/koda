/** Core, desktop and paired browsers use exactly the same policy (L03 §5.10). */
function connectOrigin(domain: string): string | null {
  // URL alone accepts path normalization, control characters and CSP metacharacters in hosts.
  if (!/^https:\/\/[^\s/?#\\@]+\/?$/iu.test(domain)) return null;
  const url = URL.parse(domain);
  if (!url || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) return null;
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  return url.hostname.split('.').every((part) => label.test(part)) ? url.origin : null;
}

export function frameCsp(connectDomains: readonly string[]): string {
  const origins = new Set(connectDomains.map(connectOrigin).filter((url) => url !== null));
  const sources = origins.size ? [...origins].join(' ') : "'none'";
  return (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
    'img-src data: blob:; font-src data:; media-src data: blob:; connect-src ' +
    sources +
    "; form-action 'none'; base-uri 'none'; frame-ancestors app://koda"
  );
}

export const FRAME_SNAPSHOT_LIFETIME_MS = 10 * 60_000;
export const ARTIFACT_CSP =
  "default-src 'none'; script-src 'unsafe-inline' koda-artifact:; " +
  "style-src 'unsafe-inline' koda-artifact:; img-src koda-artifact: data: blob:; " +
  "font-src koda-artifact: data:; media-src koda-artifact: data: blob:; connect-src 'none'; " +
  "frame-src 'none'; form-action 'none'; base-uri 'none'";

/** Insert as the first inline script. CSP cannot block these browser APIs or resource hints. */
export const FRAME_BOOTSTRAP = `(() => {
  for (const name of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCSessionDescription']) {
    delete globalThis[name];
  }
  const hints = new Set(['dns-prefetch','preconnect','prefetch','prerender']);
  function removeHint(link) {
    if (link.localName === 'link' && (link.getAttribute('rel') || '').toLowerCase().split(/\\s+/).some(rel => hints.has(rel))) {
      link.remove();
    }
  }
  function inspect(node) {
    if (node.nodeType === 1) removeHint(node);
    if (node.querySelectorAll) node.querySelectorAll('link[rel]').forEach(removeHint);
  }
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') removeHint(record.target);
      else record.addedNodes.forEach(inspect);
    }
  }).observe(document, {subtree:true, childList:true, attributes:true, attributeFilter:['rel']});
  inspect(document);
  if (globalThis.parent && parent !== globalThis) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const kodaGesture = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    const send = parent.postMessage.bind(parent);
    const now = Date.now;
    send({kodaGesture}, '*');
    // Capture native accessors before the app can replace them.
    const read = (proto, key) => Function.prototype.call.bind(Object.getOwnPropertyDescriptor(proto, key).get);
    const keyOf = read(KeyboardEvent.prototype, 'key');
    const repeat = read(KeyboardEvent.prototype, 'repeat');
    const detail = read(UIEvent.prototype, 'detail');
    const later = setTimeout.bind(globalThis);
    const held = Object.create(null);
    const gesture = () => send({kodaGesture, at: now()}, '*');
    addEventListener('keydown', event => {
      if (!event.isTrusted || repeat(event)) return;
      const key = keyOf(event);
      if (key === 'Enter' || key === ' ') held[key] = {};
      gesture();
    }, true);
    addEventListener('keyup', event => {
      if (!event.isTrusted) return;
      const key = keyOf(event);
      const press = held[key];
      // Space can click as the default action after keyup.
      if (press) later(() => { if (held[key] === press) delete held[key]; }, 0);
    }, true);
    addEventListener('click', event => {
      if (!event.isTrusted || (!detail(event) && (held.Enter || held[' ']))) return;
      gesture();
    }, true);
  }
})();`;
