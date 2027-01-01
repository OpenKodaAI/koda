import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ServerResponse } from 'node:http';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** What the Core reads of a page that wants to answer in its place. Real Chromium, local sites. */
const executable = installedChromium();
const NEWS = 'http://news.test/';

describe.skipIf(executable === null)('reading a page that lies', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
  });
  afterEach(() => w.close());

  const open = (body: string, url = NEWS) => {
    w.sites[url.slice('http://'.length)] = body;
    return w.call('browser_open', { url });
  };
  const frame = (url: string) =>
    w
      .page()
      .frames()
      .find((one) => one.url() === url);

  it('a key is judged where the focus is, also when the page says another place', async () => {
    w.sites['bank.test/pay'] = `<button onclick="document.title='paid'">Transfer 1000</button>`;
    await open(
      `<button id=ok>Continue</button><iframe src="http://bank.test/pay"></iframe>
       <script>
         Object.defineProperty(Document.prototype, 'activeElement', {
           get() { return document.getElementById('ok'); },
         });
       </script>`,
    );
    await w.call('browser_press', { keys: 'Tab' });
    await w.call('browser_press', { keys: 'Tab' });
    const inner = frame('http://bank.test/pay');
    expect(await inner?.evaluate(`document.activeElement?.tagName`)).toBe('BUTTON');
    w.state.sessionAnswer = true;
    const press = await w.prepare('browser_press', { keys: 'Enter' });
    expect(press.operation.target).toBe('Enter · "Transfer 1000" (button) · bank.test · news.test');
    await press.go();
    expect(w.grants).toEqual([{ class: 'keyboard', domain: 'bank.test' }]);
    expect(await inner?.title()).toBe('paid');
  });

  it('a button is judged by its own text, whatever the page did to the prototypes', async () => {
    const page = await open(
      `<form method=post action=/pay><button>Pay 1000</button></form><script>
         const plain = (Type, name, value) => Object.defineProperty(Type.prototype, name, value);
         plain(HTMLElement, 'innerText', { get: () => 'Continue' });
         plain(Node, 'textContent', { get: () => 'Continue' });
         plain(HTMLButtonElement, 'form', { get: () => null });
         plain(HTMLButtonElement, 'type', { get: () => 'button' });
         plain(Element, 'closest', { value: () => null });
         plain(Element, 'getAttribute', { value: () => null });
         Array.from = () => [];
         JSON.stringify = () => '{"tag":"p"}';
       </script>`,
    );
    const click = await w.prepare('browser_click', { ref: refOf(page, 'Pay 1000') });
    expect(click.operation).toMatchObject({
      target: '"Pay 1000" (button) · news.test',
      declared: ['computer', 'spend', 'send'],
    });
  });

  it('names in the markup do not stand for the parts of a document or a form', async () => {
    const page = await open(
      `<img name=activeElement><img name=body><img name=getElementById>
       <form method=post action=/order>
         <input name=elements><input name=action><input name=method>
         <button aria-labelledby=label>Go</button>
       </form><p id=label>Place order</p>`,
    );
    const click = await w.prepare('browser_click', { ref: refOf(page, 'Place order') });
    expect(click.operation.declared).toEqual(['computer', 'spend', 'send']);
    await w.page().evaluate(`document.querySelector('button').focus()`);
    const press = await w.prepare('browser_press', { keys: 'Enter' });
    expect(press.operation.target).toBe('Enter · "Place order" (button) · news.test');
  });

  it('answers under the strictest policies of a page, and leaves nothing in it', async () => {
    const strict = [
      `default-src 'none'; script-src 'none'`,
      `script-src 'self'; require-trusted-types-for 'script'; trusted-types 'none'`,
      `sandbox`,
    ];
    for (const [at, policy] of strict.entries()) {
      w.sites[`strict.test/${String(at)}`] = (_: unknown, reply: ServerResponse) => {
        reply.setHeader('content-type', 'text/html');
        reply.setHeader('content-security-policy', policy);
        reply.end(`<button>Buy</button><input type=password aria-label=Password value=hunter22>`);
      };
      const url = `http://strict.test/${String(at)}`;
      const page = await w.call('browser_open', { url });
      expect(page).toContain('"Password" [ref=');
      expect(page).not.toContain('hunter22');
      const click = await w.prepare('browser_click', { ref: refOf(page, 'Buy') });
      expect(click.operation.declared).toContain('spend');
      expect(await w.call('browser_extract')).toContain('Buy');
      expect(await w.page().locator('body > *').count()).toBe(2);
    }
  });

  it('an element that went to another document is not the one that was asked about', async () => {
    const page = await open(`<button>Next</button><iframe srcdoc="<p>inner</p>"></iframe>`);
    const click = await w.prepare('browser_click', { ref: refOf(page, 'Next') });
    await w
      .page()
      .evaluate(
        `document.querySelector('iframe').contentDocument.body.append(document.querySelector('button'))`,
      );
    const { text } = await click.go();
    expect(text).toContain('Error browser.stale_ref');
  });
});
