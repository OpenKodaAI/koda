import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/**
 * What a tool says when only a part of it was done, and which references outlive a change of the
 * address (R5222). Real Chromium.
 */
const executable = installedChromium();

describe.skipIf(executable === null)('a page that changes its address', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
  });
  afterEach(() => w.close());
  const open = (body: string) => {
    w.sites['shop.test/'] = body;
    return w.call('browser_open', { url: 'http://shop.test/' });
  };
  const outcome = async (name: string, args: object) => {
    const call = await w.prepare(name, args);
    return call.go().then(
      ({ text = '' }) => text,
      (error: unknown) => {
        const { code, detail } = error as { code?: string; detail?: string };
        return `Error ${String(code)}: ${String(detail)}`;
      },
    );
  };
  const line = (text: string) => text.split('\n')[0];
  const WRITES = `history.replaceState(null, '', '?q=' + encodeURIComponent(q.value))`;

  it.each([
    ['a form without an address', ''],
    ['a form with one', 'action="/find"'],
  ])('%s takes the text and its Enter, and the refs stay good', async (_, action) => {
    const page = await open(`<form ${action} onsubmit="document.title='sent:'+q.value;return false">
      <input id=q aria-label=Query oninput="${WRITES}"></form><button onclick="document.title='go'">Go</button>`);
    const ref = refOf(page, 'Query');
    const typed = await outcome('browser_type', { ref, text: 'red shoes', submit: true });
    expect(line(typed)).toBe('Typed 9 characters and pressed Enter.');
    expect(typed).toContain('The refs of the last snapshot still work');
    expect(await w.page().title()).toBe('sent:red shoes');
    expect(w.page().url()).toContain('?q=red%20shoes');
    await w.call('browser_click', { ref: refOf(page, 'Go') });
    expect(await w.page().title()).toBe('go');
  });

  it('a page that draws itself again keeps the refs of what stayed', async () => {
    const page = await open(`<button onclick="history.pushState(null, '', '/list');
        old.remove(); document.title='list'">List</button>
      <button id=old onclick="document.title='old'">Old</button>
      <button onclick="document.title='kept'">Kept</button>`);
    await w.call('browser_click', { ref: refOf(page, 'List') });
    expect(await outcome('browser_click', { ref: refOf(page, 'Old') })).toContain(
      'browser.stale_ref',
    );
    const now = await w.call('browser_snapshot');
    await w.call('browser_click', { ref: refOf(now, 'Kept') });
    expect(await w.page().title()).toBe('kept');
  });

  it('a new document takes all refs, also at the same address', async () => {
    const page = await open('<button>Go</button>');
    const ref = refOf(page, 'Go');
    await w.page().evaluate(`location.hash = 'x'`);
    expect(await outcome('browser_hover', { ref })).toContain('The refs of the last snapshot');
    await w.page().reload();
    expect(await outcome('browser_hover', { ref })).toContain('browser.stale_ref');
  });

  it('a form that goes somewhere else after the question is another form', async () => {
    const page = await open(`<form action="/find"><input aria-label=Query name=q></form>`);
    const ref = refOf(page, 'Query');
    const call = await w.prepare('browser_type', { ref, text: 'x', submit: true });
    await w.page().evaluate(`document.querySelector('form').action = '/buy'`);
    expect((await call.go()).text).toContain('Error browser.stale_ref');
    expect(await w.page().evaluate(`document.querySelector('input').value`)).toBe('');
  });

  it('text that went in without its Enter is not "nothing"', async () => {
    const page = await open(`<form action="/find"><input id=q aria-label=Query
      oninput="q.form.action = '/buy'"></form>`);
    const ref = refOf(page, 'Query');
    const text = await outcome('browser_type', { ref, text: 'red', submit: true });
    expect(line(text)).toContain('Typed 3 characters. Enter was not pressed.');
    expect(line(text)).toContain('browser.stale_ref');
    expect(text).not.toContain('Nothing was done');
    expect(await w.page().evaluate('q.value')).toBe('red');
  });

  it('an upload that clicked and got no choice says that it clicked', async () => {
    const page = await open(`<button onclick="document.title='clicked'">Attach</button>`);
    const args = { ref: refOf(page, 'Attach'), artifactId: 'art_1' };
    const text = await outcome('browser_upload', args);
    expect(text).toContain('Clicked it. No file was given to the page.');
    expect(await w.page().title()).toBe('clicked');
  });
});
