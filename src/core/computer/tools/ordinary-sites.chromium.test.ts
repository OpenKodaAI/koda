import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** The shapes of ordinary sites: the tools have to work on them. Real Chromium. */
const executable = installedChromium();
const PASSWORD = 'Kx9-canary-pass-word';
const SECRET = 'secret://sec_01JM0CK0000000000000000001';

describe.skipIf(executable === null)('ordinary sites', { timeout: 90_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
    w.secrets.set(SECRET, {
      kind: 'login',
      label: 'Shop',
      allowedOrigins: ['http://shop.test', 'http://auth.test'],
      requestedByAgent: null,
      value: JSON.stringify({ username: 'ada@shop.test', password: PASSWORD }),
    });
  });
  afterEach(() => w.close());

  const open = (body: string, url = 'http://shop.test/') => {
    w.sites[url.slice('http://'.length)] = body;
    return w.call('browser_open', { url });
  };
  const js = <T>(code: string) => w.page().evaluate(code) as Promise<T>;
  const fill = (page: string, name: string, field: string) =>
    w.call('browser_fill_secret', { ref: refOf(page, name), secret_ref: SECRET, field });

  it('a controlled field of React hears the value', async () => {
    // What React does: its own value tracker on the node, and onChange only when the value differs.
    const page = await open(`<input aria-label=Name id=n><output id=o></output><script>
      const node = document.getElementById('n');
      const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      let tracked = '';
      Object.defineProperty(node, 'value', {
        configurable: true,
        get() { return proto.get.call(this); },
        set(v) { tracked = '' + v; proto.set.call(this, v); },
      });
      let state = '';
      node.addEventListener('input', () => {
        const now = proto.get.call(node);
        if (now === tracked) return;
        tracked = now; state = now; o.textContent = 'state:' + state;
      });
      // A controlled field puts its state back after each event.
      node.addEventListener('input', () => queueMicrotask(() => { node.value = state; }));
    </script>`);
    await w.call('browser_type', { ref: refOf(page, 'Name'), text: 'Ada Lovelace' });
    expect(await js('document.getElementById("o").textContent')).toBe('state:Ada Lovelace');
    expect(await js('document.getElementById("n").value')).toBe('Ada Lovelace');
  });

  it('a login over two pages, the name first and then the password', async () => {
    w.sites['shop.test/step2?u=ada%40shop.test'] =
      `<form action="/home" method=post><input aria-label=Password type=password name=p><button>Sign in</button></form>`;
    const page = await open(
      `<form action="/step2"><input aria-label=Email name=u type=email><button>Next</button></form>`,
    );
    await fill(page, 'Email', 'username');
    await w.call('browser_click', { ref: refOf(page, 'Next') });
    await expect.poll(() => w.page().url()).toContain('/step2');
    const second = await w.call('browser_snapshot');
    expect(second).not.toContain('ada@shop.test');
    await fill(second, 'Password', 'password');
    expect(await js('document.querySelector("input").value')).toBe(PASSWORD);
  });

  it('a login in a frame of another site, with Enter', async () => {
    w.sites['auth.test/login'] =
      `<form action="/done"><input aria-label=Password type=password name=p></form>`;
    w.sites['auth.test/done?p=' + encodeURIComponent(PASSWORD)] = 'signed in';
    const page = await open(
      `<h1>Shop</h1><iframe src="http://auth.test/login" width=400 height=200></iframe>`,
    );
    await fill(page, 'Password', 'password');
    const said = await w.call('browser_press', { keys: 'Enter' });
    expect(said).toContain('Pressed Enter');
    await expect
      .poll(() =>
        w
          .page()
          .frames()
          .some((one) => one.url().startsWith('http://auth.test/done')),
      )
      .toBe(true);
  });

  it('a consent banner in a frame over the page, then the page under it', async () => {
    w.sites['consent.test/banner'] =
      `<button onclick="parent.postMessage('ok','*')">Accept all</button>`;
    const page = await open(`<button onclick="document.title='bought'">Buy</button>
      <iframe id=c src="http://consent.test/banner" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>
      <script>addEventListener('message', (e) => { if (e.data === 'ok') document.getElementById('c').remove(); });</script>`);
    await w.call('browser_click', { ref: refOf(page, 'Accept all') });
    await expect.poll(() => js('document.querySelectorAll("iframe").length')).toBe(0);
    const after = await w.call('browser_snapshot');
    await w.call('browser_click', { ref: refOf(after, 'Buy') });
    expect(await w.page().title()).toBe('bought');
  });

  it('a link with target=_blank opens a tab that the tools go on with', async () => {
    w.sites['shop.test/terms'] = '<h1>Terms of the shop</h1>';
    const page = await open(`<a href="/terms" target=_blank>Terms</a>`);
    const said = await w.call('browser_click', { ref: refOf(page, 'Terms') });
    expect(said).toContain('of 2 tabs');
    expect(await w.call('browser_snapshot')).toContain('Terms of the shop');
  });

  it.each([
    ['blob:', `window.URL.createObjectURL(new Blob(['a,b'], { type: 'text/csv' }))`],
    ['data:', `'data:text/csv,a%2Cb'`],
  ])('a button that makes its file in the page (%s)', async (_, address) => {
    const page = await open(`<button onclick="
      const a = document.createElement('a');
      a.href = ${address};
      a.download = 'report.csv'; document.body.append(a); a.click(); a.remove();">Export CSV</button>`);
    const said = await w.call('browser_download', { ref: refOf(page, 'Export CSV') });
    expect(said).toContain('Saved');
    expect(w.files.map(({ name, bytes }) => [name, bytes.toString()])).toEqual([
      ['report.csv', 'a,b'],
    ]);
  });

  it('a button that leads to a file of the site', async () => {
    w.sites['shop.test/file.csv'] = (_request, response) => {
      response.setHeader('content-disposition', 'attachment; filename="file.csv"').end('x,y');
    };
    const page = await open(`<button onclick="location.href='/file.csv'">Export CSV</button>`);
    await w.call('browser_download', { ref: refOf(page, 'Export CSV') });
    expect(w.files.map(({ name }) => name)).toEqual(['file.csv']);
    expect(w.page().url()).toBe('http://shop.test/');
  });

  it('a page with beforeunload lets the model leave', async () => {
    w.sites['shop.test/next'] = '<h1>Next page</h1>';
    const page = await open(`<input aria-label=Note><a href="/next">Go on</a>
      <script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'sure?'; });</script>`);
    await w.call('browser_type', { ref: refOf(page, 'Note'), text: 'draft' });
    await w.call('browser_click', { ref: refOf(page, 'Go on') });
    await expect.poll(() => w.page().url()).toBe('http://shop.test/next');
    expect(await w.call('browser_open', { url: 'http://shop.test/' })).toContain('Note');
  });

  it('a date field, a masked field and a list of suggestions', async () => {
    const page = await open(`<input type=date aria-label=Day id=d>
      <input aria-label=Phone id=t><input aria-label=City id=c role=combobox aria-expanded=false>
      <ul id=l role=listbox></ul><script>
      t.addEventListener('input', () => {
        const n = t.value.replace(/\\D/g, '').slice(0, 10);
        t.value = n.replace(/(\\d{3})(\\d{3})(\\d{0,4})/, '($1) $2-$3');
      });
      c.addEventListener('input', () => {
        l.innerHTML = ['Lisbon', 'Lima', 'Lille'].filter((x) => x.toLowerCase().startsWith(c.value.toLowerCase()))
          .map((x) => '<li role=option tabindex=-1>' + x + '</li>').join('');
      });
      l.addEventListener('click', (e) => { c.value = e.target.textContent; l.innerHTML = ''; });
    </script>`);
    await w.call('browser_type', { ref: refOf(page, 'Day'), text: '2026-03-04' });
    expect(await js('d.value')).toBe('2026-03-04');
    await w.call('browser_type', { ref: refOf(page, 'Phone'), text: '5551234567' });
    expect(await js('t.value')).toBe('(555) 123-4567');
    await w.call('browser_type', { ref: refOf(page, 'City'), text: 'li' });
    const list = await w.call('browser_snapshot');
    await w.call('browser_click', { ref: refOf(list, 'Lisbon') });
    expect(await js('c.value')).toBe('Lisbon');
  });

  it('a field in a component, typed and sent with Enter', async () => {
    const page = await open(`<x-search></x-search><script>
      customElements.define('x-search', class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: 'open' });
          root.innerHTML = '<input aria-label=Query>';
          root.querySelector('input').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') document.title = 'sent:' + e.target.value;
          });
        }
      });
    </script>`);
    const said = await w.call('browser_type', {
      ref: refOf(page, 'Query'),
      text: 'shoes',
      submit: true,
    });
    expect(said).toContain('pressed Enter');
    expect(await w.page().title()).toBe('sent:shoes');
  });

  it('a rich editor with paragraphs on a page from right to left', async () => {
    const page =
      await open(`<div dir=rtl><div contenteditable role=textbox aria-label=Body id=e><p>one</p><p>two</p></div>
      <button onclick="document.title=e.innerText.replace(/\\s+/g,' ').trim()">Save</button></div>`);
    await w.call('browser_type', { ref: refOf(page, 'Body'), text: 'hello world' });
    await w.call('browser_click', { ref: refOf(page, 'Save') });
    expect(await w.page().title()).toBe('hello world');
  });

  it('a page with a frame and a picture that never finish loading', async () => {
    w.sites['slow.test/never'] = () => undefined;
    w.sites['shop.test/never.png'] = () => undefined;
    const page = await open(`<button onclick="document.title='clicked'">Go</button>
      <img src="/never.png"><iframe src="http://slow.test/never"></iframe>`);
    await w.call('browser_click', { ref: refOf(page, 'Go') });
    expect(await w.page().title()).toBe('clicked');
  });
});
