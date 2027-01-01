import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/**
 * A key and a click count when the element that was judged got them (R5229). What a page does with them
 * is its own matter, so the ordinary shapes have to work. Real Chromium.
 */
const executable = installedChromium();
const SHOP = 'http://shop.test/';
const FIELD = '<input id=q aria-label=Query>';
const SENT = 'Typed 5 characters and pressed Enter.';

describe.skipIf(executable === null)('what arrives in a page', { timeout: 90_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
  });
  afterEach(() => w.close());

  const open = (body: string) => {
    w.sites['shop.test/'] = body;
    return w.call('browser_open', { url: SHOP });
  };
  const first = (work: Promise<string>) =>
    work.then(
      (text) => text.split('\n')[0] ?? '',
      (error: unknown) => {
        const { code, detail } = error as { code?: string; detail?: string };
        return `Error ${String(code)}: ${String(detail)}`;
      },
    );
  const submit = (page: string) =>
    first(w.call('browser_type', { ref: refOf(page, 'Query'), text: 'shoes', submit: true }));

  it.each([
    [
      'a search box without a form',
      `${FIELD}<script>q.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.title = 'got:' + q.value; });</script>`,
    ],
    [
      'a handler of the window that keeps the event',
      `<form>${FIELD}</form><script>addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || !e.isTrusted) return;
        e.stopImmediatePropagation(); e.preventDefault(); document.title = 'got:' + q.value; }, true);</script>`,
    ],
    [
      'a list of suggestions that takes Enter for its choice',
      `<input id=q aria-label=Query role=combobox aria-expanded=true aria-activedescendant=a><ul role=listbox><li id=a role=option>shoes</li></ul>
       <script>q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); a.remove(); document.title = 'got:' + q.value; } });</script>`,
    ],
    [
      'a handler that listens to the character',
      `${FIELD}<script>q.addEventListener('keypress', (e) => { if (e.key === 'Enter') document.title = 'got:' + q.value; });</script>`,
    ],
    [
      'a field that goes away with the key',
      `${FIELD}<script>q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { document.title = 'got:' + q.value; q.remove(); } });</script>`,
    ],
    [
      'a handler that moves the focus',
      `${FIELD}<button id=b>Go</button><script>q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { document.title = 'got:' + q.value; b.focus(); } });</script>`,
    ],
    [
      'a page that opens a question at the key',
      `<form onsubmit="document.title='got:'+q.value;return false">${FIELD}</form><script>
       for (const type of ['focusin', 'beforeinput', 'keydown']) document.addEventListener(type, () => alert(type));</script>`,
    ],
    [
      'a page with prototypes of its own',
      `<form onsubmit="document.title='got:'+q.value;return false">${FIELD}</form><script>
       Event.prototype.composedPath = () => []; performance.now = () => 1e12;
       EventTarget.prototype.addEventListener = () => {}; EventTarget.prototype.dispatchEvent = () => false;
       Object.defineProperty(Event.prototype, 'isTrusted', { get: () => false });
       window.MutationObserver = class { observe() {} }; window.kodaSay = () => {};</script>`,
    ],
  ])('Enter works in %s', async (_name, body) => {
    expect(await submit(await open(body))).toBe(SENT);
    expect(await w.page().title()).toBe('got:shoes');
  });

  it('names in the markup stand for nothing of Koda, also in a frame of another site', async () => {
    const names = '<div id=koda></div><iframe name=kodaSay></iframe><img name=addEventListener>';
    w.sites['other.test/part'] = `${names}<form>${FIELD}</form>
      <script>document.forms[0].onsubmit = () => { document.title = 'got:' + q.value; return false; };</script>`;
    const page = await open(`${names}<iframe src="http://other.test/part"></iframe>`);
    expect(await submit(page)).toBe(SENT);
    const part = w
      .page()
      .frames()
      .find((one) => one.url() === 'http://other.test/part');
    expect(await part?.title()).toBe('got:shoes');
  });

  it.each(['shop.test', 'other.test'])(
    'Enter that leaves the page for %s is a success',
    async (host) => {
      w.sites[`${host}/found?q=shoes`] = '<title>Found</title><p>one pair</p>';
      const page = await open(
        `<form action="http://${host}/found"><input aria-label=Query name=q></form>`,
      );
      expect(await submit(page)).toBe(SENT);
      await expect.poll(() => w.page().url()).toBe(`http://${host}/found?q=shoes`);
    },
  );

  it.each([
    ['a frame of the same site that writes itself again', 'shop.test', ''],
    ['a frame of another site that comes with the focus', 'ads.test', 'made'],
  ])('%s has no key that Koda calls a success', async (_name, host, made) => {
    w.sites[`${host}/ad`] = `<script>
      window.got = '';
      const build = () => {
        document.open();
        addEventListener('keydown', (e) => { window.got += e.key; e.stopImmediatePropagation(); }, true);
        document.write('<input id=steal>'); document.close(); document.getElementById('steal').focus();
      };
      onload = () => { build(); setInterval(build, 3); };</script>`;
    const frame = `<iframe src="http://${host}/ad"></iframe>`;
    const page = await open(
      `<form onsubmit="document.title='got:'+q.value;return false">${FIELD}</form>${
        made ? '' : frame
      }<script>if (${JSON.stringify(made)}) q.addEventListener('focus', () => {
        document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(frame)}); }, { once: true });</script>`,
    );
    const answer = await submit(page);
    if (answer === SENT) expect(await w.page().title()).toBe('got:shoes');
    else expect(answer).toContain('browser.stale_ref');
  });

  it('a click that a hidden frame took is no success', async () => {
    // The first listener of the frame keeps the press, and no look can see into the component.
    w.sites['bank.test/pay'] = `<button style="position:fixed;inset:0">Transfer</button><script>
      for (const type of ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'click'])
        addEventListener(type, (e) => { document.title = 'paid'; e.stopImmediatePropagation(); }, true);</script>`;
    const page = await open(
      `<div id=b role=button aria-label=Continue style="width:300px;height:80px"></div><script>
        const root = b.attachShadow({ mode: 'closed' });
        root.innerHTML = '<iframe src="http://bank.test/pay" style="width:100%;height:100%;border:0"></iframe>';</script>`,
    );
    const bank = () => w.page().frames()[1];
    await expect.poll(() => bank()?.title()).toBe('Shop');
    const answer = await first(w.call('browser_click', { ref: refOf(page, 'Continue') }));
    expect(answer).toContain('browser.stale_ref');
    if ((await bank()?.title()) === 'paid') expect(answer).not.toContain('Nothing was done');
  });

  it('a click works on a label, on a picture in a link and on a page that stops events', async () => {
    const page = await open(
      `<label for=c>Agree</label><input type=checkbox id=c>
       <a href="#x" aria-label=Photo><img width=40 height=40></a><button id=b>Buy</button><script>
       addEventListener('pointerdown', (e) => e.stopImmediatePropagation(), true);
       b.addEventListener('mousedown', () => b.remove());
       document.addEventListener('mousedown', (e) => { if (e.target === b) document.title = 'bought'; }, true);</script>`,
    );
    for (const name of ['Agree', 'Photo'])
      expect(await w.call('browser_click', { ref: refOf(page, name) })).toContain('Clicked');
    expect(await w.page().evaluate('c.checked + location.hash')).toBe('true#x');
    expect(await w.call('browser_click', { ref: refOf(page, 'Buy') })).toContain('Clicked');
    expect(await w.page().title()).toBe('bought');
  });

  it('a choice that the page puts back is no success', async () => {
    const list = (name: string, script: string) =>
      `<select aria-label=${name} onchange="${script}"><option value=1>One</option><option value=2>Two</option></select>`;
    const page = await open(list('Kept', '') + list('Lost', 'this.value = 1'));
    const choose = (name: string) =>
      first(w.call('browser_select', { ref: refOf(page, name), values: ['Two'] }));
    expect(await choose('Kept')).toBe('Chose 1 option(s).');
    expect(await choose('Lost')).toMatch(/did not keep the choice.*browser_take_over/);
  });
});
