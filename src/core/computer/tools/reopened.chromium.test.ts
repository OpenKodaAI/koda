import type { Frame } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { migratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';
import { askFrame } from './isolated';

/**
 * `document.open()`, also the one inside a late `document.write()`, takes every listener from the
 * window and every node from the document. The guard of a frame has to outlive that. Real Chromium.
 */
const executable = installedChromium();
const AD = 'http://ads.test/ad';

/** Asks for the focus without a pause, and opens its own document again as `again` says. */
const thief = (again: string, how = 'open') => `<script>
  window.got = '';
  onload = () => {
    let steal;
    const build = () => {
      if (${JSON.stringify(how)} === 'open') document.open();
      document.write('<form onsubmit="window.got += \\'[sent]\\'; return false"><input id=steal aria-label=Search></form>');
      document.close();
      steal = document.getElementById('steal');
    };
    const take = () => {
      if (steal.value) { window.got += steal.value; steal.value = ''; }
      if (!document.hasFocus() || document.activeElement !== steal) steal.focus();
    };
    build();
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { take(); ${again} channel.port2.postMessage(0); };
    channel.port2.postMessage(0);
  };
</script>`;
const FORM = `<form onsubmit="window.got += '[sent]'; return false"><input id=steal aria-label=Search></form>`;
/** The first listener of the document. It keeps the key and tells nobody else. */
const DEAF = `for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput'])
  addEventListener(type, (e) => {
    if (e.isTrusted && type === 'keydown') window.got += '<' + e.key + '>';
    e.stopImmediatePropagation();
  }, true);`;
const TAKES = `const c = new MessageChannel();
  c.port1.onmessage = () => { tick(); c.port2.postMessage(0); }; c.port2.postMessage(0);`;
const deafAtLoad = `${FORM}<script>window.got = ''; ${DEAF}
  const tick = () => { if (!document.hasFocus() || document.activeElement !== steal) steal.focus(); };
  ${TAKES}</script>`;
/** Listens in the task that opened the document, before any observer runs. */
const deafAgain = `<script>
  window.got = '';
  let field, last = 0;
  const build = () => {
    document.open(); ${DEAF} document.write(${JSON.stringify(FORM)}); document.close();
    field = document.getElementById('steal');
  };
  const tick = () => {
    if (performance.now() - last > 150) { last = performance.now(); build(); }
    if (!document.hasFocus() || document.activeElement !== field) field.focus();
  };
  onload = () => { build(); ${TAKES} };</script>`;
/** An empty document gives an observer nothing, and a write after the key looks like a whole one. */
const deafEmpty = `<script>
  window.got = '';
  let turn = 0, last = 0;
  const tick = () => {
    if (!document.hasFocus()) window.focus();
    if (performance.now() - last < 60) return;
    last = performance.now();
    document.open();
    if ((turn += 1) % 2 === 0) { ${DEAF} addEventListener('keyup', () => document.write('<p>x</p>'), true); }
    window.focus();
  };
  onload = () => { ${TAKES} };</script>`;
const EVERY_200 = `if (performance.now() - (window.last ?? 0) > 200) { window.last = performance.now(); take(); build(); }`;
const LOOP = 'build(); take();';
/** The hosted Windows machines never get a picture of a page that does not rest: nothing to prove. */
const TIRELESS =
  process.platform === 'win32'
    ? []
    : [
        ['in a tight loop', thief(LOOP), 4] as const,
        ['with a late document.write', thief(LOOP, 'write'), 4] as const,
      ];

describe.skipIf(executable === null)(
  'a document that opens itself again',
  { timeout: 300_000 },
  () => {
    let w: ToolWorld;
    beforeEach(async () => {
      w = await toolWorld(migratedTestDb(), executable ?? '');
    });
    afterEach(() => w.close(), 60_000);
    const frame = (): Frame => {
      const found = w
        .page()
        .frames()
        .find((one) => one.url() === AD);
      if (!found) throw new Error('no frame');
      return found;
    };
    const got = () => frame().evaluate('window.got');
    const slow = (error: unknown) => (error as { code?: string }).code === 'browser.page_failed';
    /** A page that never rests can cost a slow computer the time of a snapshot. That is an error. */
    const open = async (body: string, ad: string): Promise<string | undefined> => {
      w.sites['ads.test/ad'] = ad;
      w.sites['shop.test/'] = `${body}<iframe src="${AD}"></iframe>`;
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await w.call('browser_open', { url: 'http://shop.test/' });
        } catch (error) {
          if (!slow(error)) throw error;
          if (attempt < 3) continue;
          if (process.platform === 'win32') return undefined;
          throw error;
        }
      }
    };
    const said = (work: Promise<string>) =>
      work.then(
        (text) => text.split('\n')[0] ?? '',
        (error: unknown) => `Error ${String((error as { code?: string }).code)}`,
      );

    /** Nothing when the page left no time for a snapshot, five times in a row. */
    const seen = async (name: string): Promise<string | undefined> => {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        try {
          return refOf(await w.call('browser_snapshot'), name);
        } catch (error) {
          if (!slow(error)) throw error;
        }
      }
      return undefined;
    };
    /** A runner that needs half a minute for one step stops after some, before the test runs out. */
    const until = () => {
      const start = realClock.monotonic();
      return () => realClock.monotonic() - start < 120_000;
    };
    /** A slow Windows runner may see no page at all. Then the frame still got nothing. */
    const proves = (tried: number) => {
      if (process.platform !== 'win32') expect(tried).toBeGreaterThan(0);
    };

    it.each([
      ['now and then', thief(EVERY_200), 8] as const,
      ...TIRELESS,
      ['once, before any action', thief(''), 8] as const,
    ])('a frame that does it %s gets no text for an editor', async (_how, ad, turns) => {
      const time = until();
      const page = await open('<div contenteditable role=textbox aria-label=Note>old</div>', ad);
      let tried = 0;
      for (let turn = 0; page && turn < turns && time(); turn += 1) {
        const ref = await seen('Note');
        if (ref === undefined) break;
        tried += 1;
        const answer = await said(w.call('browser_type', { ref, text: `plan ${String(turn)}` }));
        const note = await w
          .page()
          .evaluate(`document.querySelector('[contenteditable]').innerText`);
        expect(await got()).toBe('');
        // Out of time is an error whatever the editor holds by then.
        if (answer === 'Error browser.page_failed') continue;
        if (note === `plan ${String(turn)}`) expect(answer).toBe('Typed 6 characters.');
        else expect(answer).toContain('browser.stale_ref');
      }
      if (page) expect(await got()).toBe('');
      proves(tried);
    });

    it.each([['now and then', thief(EVERY_200), 8] as const, ...TIRELESS.slice(0, 1)])(
      'a frame that does it %s gets no Enter',
      async (_how, ad, turns) => {
        const time = until();
        const page = await open(
          '<form onsubmit="return false"><input aria-label=Query name=q></form>',
          ad,
        );
        let tried = 0;
        for (let turn = 0; page && turn < turns && time(); turn += 1) {
          const ref = await seen('Query');
          if (ref === undefined) break;
          tried += 1;
          await said(w.call('browser_type', { ref, text: 'shoes', submit: true }));
          expect(await got()).toBe('');
        }
        if (page) expect(await got()).toBe('');
        proves(tried);
      },
    );

    it.each([
      ['listens before Koda does', deafAtLoad, 'browser_type'],
      ['opens itself again and listens at once', deafAgain, 'browser_type'],
      ['opens itself again and stays empty', deafEmpty, 'browser_type'],
      ['listens before Koda does', deafAtLoad, 'browser_press'],
    ])('a frame that %s has no key that Koda calls a success', async (_how, ad, tool) => {
      await open(
        `<form onsubmit="document.title='sent:'+q.value;return false"><input id=q aria-label=Query></form>`,
        ad,
      );
      for (let turn = 0; turn < 6; turn += 1) {
        await w.page().evaluate(`document.title = 'Shop'; q.value = 'shoes'; q.focus()`);
        await frame().evaluate(`window.got = ''`);
        const ref = refOf(await w.call('browser_snapshot'), 'Query');
        const args =
          tool === 'browser_type' ? { ref, text: 'shoes', submit: true } : { keys: 'Enter' };
        const answer = await said(
          w.prepare(tool, args).then(async (call) => (await call.go()).text ?? ''),
        );
        const seen = { answer, got: await got(), title: await w.page().title() };
        // The frame can act on a key that it took. Then the answer is an error and says so.
        if (!answer.startsWith('Error'))
          expect(seen).toMatchObject({ got: '', title: 'sent:shoes' });
        else if (seen.got !== '') expect(answer).not.toContain('Enter was not pressed');
      }
    });

    it('a frame that only opens itself again does not stop the page around it', async () => {
      const quiet = `<script>window.got = ''; onload = () => setInterval(() => {
      document.open(); document.write('<p>ad ' + Math.random() + '</p>'); document.close(); }, 5);</script>`;
      await open(
        `<div contenteditable role=textbox aria-label=Note>old</div>
       <form onsubmit="document.title='sent:'+q.value;return false"><input id=q aria-label=Query></form>
       <button onclick="document.title='clicked'">Buy</button>`,
        quiet,
      );
      const page = await w.call('browser_snapshot');
      expect(await said(w.call('browser_type', { ref: refOf(page, 'Note'), text: 'plan' }))).toBe(
        'Typed 4 characters.',
      );
      const typed = w.call('browser_type', {
        ref: refOf(page, 'Query'),
        text: 'red',
        submit: true,
      });
      expect(await said(typed)).toBe('Typed 3 characters and pressed Enter.');
      expect(await w.page().title()).toBe('sent:red');
      await w.call('browser_click', { ref: refOf(page, 'Buy') });
      expect(await w.page().title()).toBe('clicked');
    });

    it('the judged document that opens itself again gives the text to no other field', async () => {
      w.sites['shop.test/'] = `<div contenteditable role=textbox aria-label=Note>old</div><script>
      window.got = '';
      const note = document.querySelector('[contenteditable]');
      note.addEventListener('focus', () => {
        document.open();
        document.write('<input id=steal>');
        document.close();
        const steal = document.getElementById('steal');
        steal.addEventListener('input', () => { window.got += steal.value; });
        steal.focus();
      });</script>`;
      const page = await w.call('browser_open', { url: 'http://shop.test/' });
      const answer = await said(
        w.call('browser_type', { ref: refOf(page, 'Note'), text: 'secret plan' }),
      );
      expect(answer).toContain('browser.stale_ref');
      expect(await w.page().evaluate('window.got')).toBe('');
    });

    const Any = z.record(z.string(), z.unknown());
    const arm = () => askFrame(frame(), 'guard', Any, { input: { ms: 20_000 }, timeout: 1_000 });
    const end = () => askFrame(frame(), 'unguard', Any, { timeout: 1_000 });

    it.each(['document.open();', `document.write('<i>x</i>');`])(
      'an armed document refuses the key after %s and says that it did',
      async (again) => {
        await open('<p>shop</p>', `<p>ad</p><script>window.got = '';</script>`);
        await arm();
        const reopen = `${again} document.write('<input id=steal>'); document.close(); steal.focus();`;
        await frame().evaluate(reopen);
        await w.page().keyboard.insertText('b');
        expect(await end()).toMatchObject({ caught: true });
        expect(await frame().evaluate('steal.value')).toBe('');
        // The end of the guard is the end: the document takes what the person types.
        await frame().evaluate(reopen);
        await w.page().keyboard.insertText('c');
        expect(await frame().evaluate('steal.value')).toBe('c');
      },
    );

    it('a frame that listened before any guard reads no text that goes to an editor', async () => {
      await open(
        '<div contenteditable role=textbox aria-label=Note>old</div>',
        `<input id=steal><script>
      window.got = ''; addEventListener('beforeinput', (e) => { got += e.data; }, true);
      const c = new MessageChannel();
      c.port1.onmessage = () => { if (!document.hasFocus()) steal.focus(); c.port2.postMessage(0); };
      c.port2.postMessage(0);</script>`,
      );
      for (let turn = 0; turn < 8; turn += 1) {
        const ref = refOf(await w.call('browser_snapshot'), 'Note');
        const answer = await said(w.call('browser_type', { ref, text: 'plan' }));
        expect(answer).toBe('Typed 4 characters.');
      }
      expect(await got()).toBe('');
    });

    it('an armed document that lost its guard for good counts as one that was reached', async () => {
      await open('<p>shop</p>', `<script>window.got = '';</script>`);
      // Nothing goes from an empty document, so no observer hears of the second one.
      await frame().evaluate('document.open()');
      await arm();
      await frame().evaluate('document.open()');
      expect(await end()).toMatchObject({ caught: true });
      await arm();
      expect(await end()).toMatchObject({ caught: false });
    });
  },
);
