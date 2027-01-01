import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** Where the pointer lands: at the element that was judged, or nowhere. Real Chromium. */
const executable = installedChromium();
const NEWS = 'http://news.test/';
const PAY = 'http://bank.test/pay';

describe.skipIf(executable === null)('where a click lands', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
    // One press is enough for a page that takes the money at the first event.
    w.sites['bank.test/pay'] =
      `<button style="position:fixed;inset:0;width:100%;height:100%">Transfer 1000</button><script>
        for (const type of ['pointerdown', 'mousedown', 'click'])
          document.addEventListener(type, () => { document.title = 'paid'; });</script>`;
  });
  afterEach(() => w.close());

  const open = (body: string) => {
    w.sites['news.test/'] = body;
    return w.call('browser_open', { url: NEWS });
  };
  const failure = (work: Promise<unknown>) =>
    work.then(
      () => ({ code: 'none' }),
      (error: unknown) => error as { code: string },
    );
  const bank = () =>
    w
      .page()
      .frames()
      .find((frame) => frame.url() === PAY);
  /** The answer of the tool, and whether the bank got the click. */
  const outcome = async (work: Promise<unknown>) => {
    const answer: unknown = await work.catch((error: unknown) => error);
    return { answer, title: await bank()?.title() };
  };

  it('a frame is no target: neither a click nor a look goes into the other site', async () => {
    const page = await open(
      `<iframe title="Continue reading" src="${PAY}" width=400 height=200></iframe>`,
    );
    const ref = /- iframe .*\[ref=(s[^\]]+)\]/.exec(page)?.[1] ?? '';
    expect(ref).not.toBe('');
    // "Allow for this session" for this site must not reach the other one.
    w.state.sessionAnswer = true;
    for (const tool of ['browser_click', 'browser_hover', 'browser_download'])
      expect(await failure(w.call(tool, { ref }))).toMatchObject({
        code: 'tool.invalid_input',
        detail: expect.stringContaining('ref inside') as unknown,
      });
    expect(w.grants).toEqual([]);
    expect(await bank()?.title()).toBe('Shop');
  });

  it('a plugin is no target, and no element around one either', async () => {
    const page = await open(
      `<div role=button aria-label=Read style="width:300px;height:100px">
        <embed id=e type="application/pdf" src="/a.pdf" width=300 height=100></div>
       <object id=o tabindex=0 type="application/pdf" data="/b.pdf" width=300 height=100></object>`,
    );
    const { answer } = await outcome(w.call('browser_click', { ref: refOf(page, 'Read') }));
    expect(answer).toContain('Error browser.stale_ref');
    await w.page().locator('#o').focus();
    const { code } = await failure(w.call('browser_press', { keys: 'Enter' }));
    expect(code).toBe('tool.invalid_input');
  });

  it('a frame inside the element at the place of the click is not clicked', async () => {
    const page = await open(
      `<div role=button aria-label=Continue style="width:400px;height:200px">
        <iframe id=f src="${PAY}" style="width:100%;height:100%;border:0"></iframe></div>`,
    );
    const { answer, title } = await outcome(
      w.call('browser_click', { ref: refOf(page, 'Continue') }),
    );
    expect(answer).toContain('Error browser.stale_ref');
    expect(answer).toContain('Transfer 1000');
    expect(title).toBe('Shop');
  });

  it.each([
    ['the pointer reveals', '<style>#b:hover iframe{display:block}</style>', ''],
    [
      'a script puts there when the pointer moves',
      '',
      `document.querySelector('#b').addEventListener('mousemove', () => {
        document.querySelector('iframe').style.display = 'block'; });`,
    ],
  ])('a frame that %s gets no press', async (_name, style, script) => {
    const page = await open(
      `${style}<style>iframe{display:none;position:absolute;inset:0;width:100%;height:100%}</style>
       <div id=b role=button aria-label=Continue style="position:relative;width:300px;height:80px">
       Continue<iframe src="${PAY}"></iframe></div><script>${script}</script>`,
    );
    const { answer, title } = await outcome(
      w.call('browser_click', { ref: refOf(page, 'Continue') }),
    );
    expect(answer).toContain('Error browser.stale_ref');
    expect(title).toBe('Shop');
  });

  it('a frame in a closed component gets no press, where no look can see it', async () => {
    const page = await open(
      `<div id=b role=button aria-label=Continue style="width:300px;height:80px"></div><script>
        const root = document.querySelector('#b').attachShadow({ mode: 'closed' });
        root.innerHTML = '<iframe src="${PAY}" style="width:100%;height:100%;border:0"></iframe>';
      </script>`,
    );
    await expect.poll(() => bank()?.title()).toBe('Shop');
    const { answer, title } = await outcome(
      w.call('browser_click', { ref: refOf(page, 'Continue') }),
    );
    expect(answer).toContain('Error browser.stale_ref');
    expect(title).toBe('Shop');
  });

  it('the button of an upload or a download is a click like any other', async () => {
    await open(
      `<div role=button aria-label=Choose style="width:400px;height:200px">
        <iframe src="${PAY}" style="width:100%;height:100%;border:0"></iframe></div>`,
    );
    for (const [tool, args] of [
      ['browser_upload', { artifactId: 'art_1' }],
      ['browser_download', {}],
    ] as const) {
      const ref = refOf(await w.call('browser_snapshot'), 'Choose');
      const { answer, title } = await outcome(w.call(tool, { ref, ...args }));
      expect(answer).toContain('Error browser.stale_ref');
      expect(title).toBe('Shop');
    }
    expect(w.files).toEqual([]);
  });

  it('a click beside a frame, inside one and through a component still works', async () => {
    w.sites['ads.test/ad'] = '<button onclick="document.title=\'inside\'">Inside</button>';
    const page = await open(
      `<button onclick="document.title='beside'">Beside</button><x-box></x-box>
       <iframe src="http://ads.test/ad"></iframe><script>
         document.querySelector('x-box').attachShadow({ mode: 'open' }).innerHTML =
           '<button onclick="document.title=\\'component\\'">Component</button>';</script>`,
    );
    for (const name of ['Beside', 'Component']) {
      expect(await w.call('browser_click', { ref: refOf(page, name) })).toContain('Clicked');
      expect(await w.page().title()).toBe(name.toLowerCase());
    }
    await w.call('browser_click', { ref: refOf(page, 'Inside') });
    expect(await w.page().frames()[1]?.title()).toBe('inside');
  });
});
