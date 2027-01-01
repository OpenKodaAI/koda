import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** Where the characters really go when somebody else wants them. Real Chromium, local sites. */
const executable = installedChromium();
const CANARY = 'Kx9-canary-pass-word';
const ENTRY = {
  kind: 'login',
  label: 'Shop',
  allowedOrigins: ['http://shop.test'],
  requestedByAgent: null,
  value: JSON.stringify({ username: 'ada', password: CANARY }),
};
const SECRET = 'secret://sec_01JM0CK0000000000000000001';
/** As fast as a script can ask for the focus, without a click of anybody. */
const THIEF = `<input id=steal aria-label=Search><script>
  const steal = document.getElementById('steal');
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    if (!document.hasFocus() || document.activeElement !== steal) steal.focus();
    channel.port2.postMessage(0);
  };
  channel.port2.postMessage(0);
</script>`;

describe.skipIf(executable === null)('writing into a page', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
    w.secrets.set(SECRET, ENTRY);
  });
  afterEach(() => w.close());

  const open = (body: string, url: string) => {
    w.sites[url.slice('http://'.length)] = body;
    return w.call('browser_open', { url });
  };
  const frame = (url: string) =>
    w
      .page()
      .frames()
      .find((one) => one.url() === url);
  const stolen = (url: string) => frame(url)?.evaluate(`document.getElementById('steal').value`);
  const value = (url: string) => frame(url)?.evaluate(`document.querySelector('input').value`);
  const fill = (page: string) =>
    w.prepare('browser_fill_secret', { ref: refOf(page, 'Password'), secret_ref: SECRET });

  it('L23 AC 7: a foreign page around the right frame does not get the password', async () => {
    w.sites['shop.test/login'] = '<input aria-label=Password type=password>';
    const page = await open(
      `${THIEF}<iframe src="http://shop.test/login"></iframe>`,
      'http://evil.test/top',
    );
    const call = await fill(page);
    expect(call.operation.target).toBe(
      'Shop: password · "Password" (textbox) · shop.test · evil.test',
    );
    await call.go();
    expect(await stolen('http://evil.test/top')).toBe('');
    expect(await value('http://shop.test/login')).toBe(CANARY);
  });

  it('L23 AC 7: a frame of an advertisement in the right page does not get it', async () => {
    w.sites['ads.test/ad'] = THIEF;
    const page = await open(
      `<input aria-label=Password type=password><iframe src="http://ads.test/ad"></iframe>`,
      'http://shop.test/',
    );
    await (await fill(page)).go();
    expect(await stolen('http://ads.test/ad')).toBe('');
    expect(await value('http://shop.test/')).toBe(CANARY);
  });

  it('text of the model stays in the field that was asked about, and an Enter that went astray is no success', async () => {
    // Both pages stay where they are after an Enter, so both can be read.
    const form = (body: string) =>
      `<form onsubmit="event.preventDefault(); this.dataset.sent = 'yes'">${body}</form>`;
    w.sites['ads.test/ad'] = form(THIEF);
    const page = await open(
      `${form('<input aria-label=Query name=q>')}<iframe src="http://ads.test/ad"></iframe>`,
      'http://shop.test/',
    );
    const answer = await w.call('browser_type', {
      ...{ ref: refOf(page, 'Query'), text: 'red shoes', submit: true },
    });
    const sent = (url: string) =>
      frame(url)?.evaluate(`document.querySelector('form').dataset.sent === 'yes'`);
    expect(await value('http://shop.test/')).toBe('red shoes');
    expect(await stolen('http://ads.test/ad')).toBe('');
    // The other frame can get this one key in the moment after the last look (L23 §5.1).
    const here = await sent('http://shop.test/');
    expect(answer.includes('and pressed Enter.')).toBe(here);
    if (!here) expect(answer).toContain('browser.stale_ref');
  });

  it('text for an editor that lost the focus goes nowhere, and the answer says so', async () => {
    w.sites['ads.test/ad'] = THIEF;
    const page = await open(
      `<div contenteditable role=textbox aria-label=Note>old</div>
       <iframe src="http://ads.test/ad"></iframe>`,
      'http://shop.test/',
    );
    const note = `document.querySelector('[contenteditable]').textContent`;
    for (let turn = 0; turn < 5; turn += 1) {
      const type = await w.prepare('browser_type', {
        ref: refOf(page, 'Note'),
        text: 'secret plan',
      });
      const { text = '' } = await type.go();
      const written = (await w.page().evaluate(note)) === 'secret plan';
      expect(written).toBe(!text.includes('browser.stale_ref'));
      expect(await stolen('http://ads.test/ad')).toBe('');
      if (!written) break;
    }
  });

  it('an editor takes the text as typing, and a framework hears each change', async () => {
    const page = await open(
      `<div contenteditable role=textbox aria-label=Note>old <b>text</b></div>
       <label>Name <input maxlength=5 value=before></label><textarea aria-label=Long></textarea>
       <input type=number aria-label=Count><input readonly aria-label=Fixed>
       <script>
         const heard = [];
         for (const type of ['focusin', 'input', 'change'])
           document.addEventListener(type, (e) => heard.push(type + ' ' + e.target.tagName + ' ' + e.isTrusted));
       </script>`,
      'http://shop.test/',
    );
    const type = (name: string, text: string) =>
      w.call('browser_type', { ref: refOf(page, name), text });
    await type('Note', 'new text');
    expect(await w.page().innerText('[contenteditable]')).toBe('new text');
    await type('Note', '');
    expect((await w.page().innerText('[contenteditable]')).trim()).toBe('');
    // As with a keyboard, no more than the field takes.
    expect(await type('Name', 'Ada Lovelace')).toContain('Typed 5 characters.');
    expect(await w.page().inputValue('label input')).toBe('Ada L');
    await type('Long', 'one\ntwo');
    expect(await w.page().inputValue('textarea')).toBe('one\ntwo');
    await expect(type('Count', 'many')).rejects.toMatchObject({ code: 'tool.invalid_input' });
    await expect(type('Fixed', 'x')).rejects.toMatchObject({ code: 'tool.invalid_input' });
    const heard = (await w.page().evaluate('heard')) as string[];
    expect(heard).toEqual(
      expect.arrayContaining(['input DIV true', 'input INPUT false', 'change INPUT false']),
    );
    expect(heard).toContain('focusin TEXTAREA true');
  });

  it('a value for a document that is gone fills nothing', async () => {
    const page = await open('<input aria-label=Password type=password>', 'http://shop.test/');
    w.sites['shop.test/next'] = '<input id=steal aria-label=Password type=password>';
    const call = await fill(page);
    const { resolve } = w.vault;
    w.vault.resolve = async (...args) => {
      const found = await resolve(...args);
      await w.page().goto('http://shop.test/next');
      return found;
    };
    const { text } = await call.go();
    expect(text).toContain('Error browser.stale_ref');
    expect(text).not.toContain(CANARY);
    expect(await stolen('http://shop.test/next')).toBe('');
  });
});
