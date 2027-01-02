import type { ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KodaError } from '../../kernel';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/**
 * What else happens in a page while Koda gets the file of a link (R5230, R5232): the document says
 * where links open, other frames load, and other downloads begin. Real Chromium.
 */
const executable = installedChromium();
const SHOP = 'http://shop.test/';
const FILE = 'http://shop.test/file';
const BANK = 'http://bank.test/transfer?to=mallory&amount=100';
const LINK = `<a href="${BANK}">Report</a>`;
const PART = '<iframe name=side src="/part"></iframe>';

describe.skipIf(executable === null)('a link and the rest of the page', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  let asked: string[];
  const answers = (address: string, head: Record<string, string>, body = 'data', status = 200) =>
    (w.sites[address.replace('http://', '')] = (_: unknown, reply: ServerResponse) => {
      asked.push(address);
      reply.writeHead(status, head);
      reply.end(body);
    });
  const attached = (name: string) => ({ 'content-disposition': `attachment; filename="${name}"` });
  beforeEach(async () => {
    asked = [];
    w = await toolWorld(migratedTestDb(), executable ?? '');
    answers(BANK, { 'content-type': 'text/html' }, '<title>Bank</title>Transfer done');
    answers(FILE, attached('judged.txt'), 'judged');
    answers('http://evil.test/other', attached('other.txt'), 'other');
    w.sites['shop.test/part'] = 'part';
  });
  afterEach(() => w.close(), 60_000);

  const get = async (body: string) => {
    w.sites['shop.test/'] = body;
    const page = await w.call('browser_open', { url: SHOP });
    // A page can open a tab by itself, and that one is in front then, or closed already.
    const front = w.page();
    const tab =
      front
        .context()
        .pages()
        .find((one) => one.url() === SHOP) ?? front;
    const download = await w.prepare('browser_download', { ref: refOf(page, 'Report') });
    // A page that moves its frames all the time can take one away in the middle of this.
    for (const frame of tab.frames())
      await frame.evaluate('window.go?.()').catch(() => expect(body).not.toContain('go ='));
    const answer = await download.go().then(
      ({ text = '' }) => text.split('\n')[0] ?? '',
      (error: unknown) => {
        const { code, detail } = error as { code?: string; detail?: string };
        return `Error ${String(code)}: ${String(detail)}`;
      },
    );
    // What was held goes on now, and a document that should not come has the time to.
    await tab.evaluate('new Promise((done) => setTimeout(done, 400))');
    const pages = tab.context().pages();
    return {
      answer,
      asked,
      tabs: pages.map((one) => one.url()).filter((url) => url !== 'about:blank'),
      frames: tab.frames().map((one) => one.url()),
      files: w.files.map(({ bytes }) => bytes.toString()),
    };
  };

  it.each([
    ['_top in a frame of the same site', '<iframe src="/part"></iframe>', '_top'],
    ['_blank', '', '_blank'],
    ['the name of a frame', PART, 'side'],
  ])('<base target> with %s moves no tab and no frame', async (_name, around, target) => {
    const base = `<base target="${target}">${LINK}`;
    if (target === '_top') w.sites['shop.test/part'] = base;
    const seen = await get(target === '_top' ? around : base + around);
    expect(seen).toMatchObject({
      answer: expect.stringContaining('leads to a page') as unknown,
      asked: [BANK],
      tabs: [SHOP],
      frames: around === '' ? [SHOP] : [SHOP, `${SHOP}part`],
      files: [],
    });
  });

  it('<base target> and <base href> let no address by that L09 denies', async () => {
    answers('http://cdn.test/go', { location: BANK }, '', 302);
    w.state.judge = (url) => {
      if (url === BANK) throw new KodaError('guardrail.denied');
    };
    const link = '<a href="/go">Report</a>';
    expect(
      await get(`<base target=side href="http://cdn.test/">${link}
        <iframe name=side src="http://shop.test/part"></iframe>`),
    ).toMatchObject({
      answer: expect.stringContaining('The link leads on to bank.test') as unknown,
      asked: ['http://cdn.test/go'],
      frames: [SHOP, `${SHOP}part`],
    });
  });

  it.each([
    ['nothing', 204, { 'content-type': 'text/html' }, ''],
    ['the wish for a new form', 205, { 'content-type': 'text/html' }, ''],
    [
      'parts that replace each other',
      200,
      { 'content-type': 'multipart/x-mixed-replace; boundary=x' },
      'x',
    ],
    [
      'a header that leads on later',
      200,
      { 'content-type': 'text/plain', refresh: `0; url=${BANK}` },
      'x',
    ],
    ['a picture with a script', 200, { 'content-type': 'image/svg+xml' }, 'svg'],
    ['a document without a type', 200, {}, 'svg'],
    ['a page with an odd type', 200, { 'content-type': ' TEXT/HTML;charset=x' }, 'svg'],
    [
      'a page that is named inline',
      200,
      { 'content-type': 'text/html', 'content-disposition': 'inline' },
      'svg',
    ],
    ['a choice', 300, { 'content-type': 'text/html', refresh: `0; url=${BANK}` }, 'x'],
  ])('%s of another site is never the document', async (_what, status, head, kind) => {
    const body = `<svg xmlns="http://www.w3.org/2000/svg"><script>top.location='${BANK}'</script></svg><meta http-equiv=refresh content="0;url=${BANK}">`;
    answers('http://cdn.test/f', head as Record<string, string>, kind && body, status);
    const seen = await get('<a href="http://cdn.test/f">Report</a>');
    expect(seen).toMatchObject({ tabs: [SHOP], frames: [SHOP], asked: ['http://cdn.test/f'] });
    expect(seen.answer).toMatch(/^(?:Saved |Error browser\.download_failed)/);
  });

  it('a page of the same site is a file, and nothing in it runs', async () => {
    const page = `<meta http-equiv=refresh content="0;url=${BANK}"><script>top.location='${BANK}'</script>`;
    answers(FILE, { 'content-type': 'text/html' }, page);
    expect(await get('<a href="/file">Report</a>')).toMatchObject({
      asked: [FILE],
      tabs: [SHOP],
      files: [page],
    });
  });

  it.each([301, 303, 308])('a redirect with %i gives the file', async (status) => {
    answers('http://shop.test/go', { location: 'http://cdn.test/f#part' }, '', status);
    answers('http://cdn.test/f', attached('f.txt'), 'far');
    expect(await get('<a href="/go">Report</a>')).toMatchObject({ tabs: [SHOP], files: ['far'] });
  });

  it('the kill switch in a chain says what was asked before', async () => {
    answers('http://shop.test/go', { location: 'http://cdn.test/next' }, '', 302);
    answers('http://cdn.test/next', { location: BANK }, '', 307);
    w.state.judge = (url) => {
      if (url === BANK) throw new KodaError('guardrail.killed');
    };
    const seen = await get('<a href="/go">Report</a>');
    expect(seen).toMatchObject({
      asked: ['http://shop.test/go', 'http://cdn.test/next'],
      tabs: [SHOP],
      files: [],
    });
    expect(seen.answer).toContain(
      'Error guardrail.killed: The link was followed to shop.test, then cdn.test.',
    );
    expect(seen.answer).not.toContain('Nothing was done');
  });

  it.each([
    [
      'a frame of the page',
      `${PART}<script>setInterval(() => {
      frames[0].location = 'http://evil.test/other'; }, 30);</script>`,
    ],
    [
      'new frames',
      // Twenty at a time: without an end, a slow machine has hundreds of them to go through.
      `<script>setInterval(() => { const f = document.createElement('iframe');
      f.src = 'http://evil.test/other'; document.body.append(f);
      if (frames.length > 20) document.querySelector('iframe').remove(); }, 30);</script>`,
    ],
    ['a frame of another site', '<iframe src="http://ads.test/ad"></iframe>'],
    [
      'another link',
      `<script>setInterval(() => { const a = document.createElement('a');
      a.href = '/second'; a.download = ''; a.click(); }, 30);</script>`,
    ],
    [
      'a new tab',
      `<script>setInterval(() => { window.open('http://evil.test/other'); }, 200);</script>`,
    ],
  ])('%s that loads another file at the same time does not give it', async (_who, more) => {
    answers('http://shop.test/second', attached('second.txt'), 'second');
    w.sites['ads.test/ad'] = `<script>setInterval(() => { const a = document.createElement('a');
      a.href = 'http://ads.test/own'; a.download = ''; a.click(); }, 30);</script>`;
    answers('http://ads.test/own', attached('own.txt'), 'own');
    const { answer, files, frames } = await get(`<a href="/file">Report</a>${more}`);
    expect(files).toEqual(answer.startsWith('Saved') ? ['judged'] : []);
    expect(frames[0]).toBe(SHOP);
  });

  it('a page hears nothing of the link, and what it loads by itself goes on after it', async () => {
    w.sites['shop.test/next'] = 'next';
    answers(FILE, attached('judged.txt'), 'judged');
    const seen = await get(`<a href="/file">Report</a>${PART}<script>
      window.heard = [];
      navigation.addEventListener('navigate', (e) => heard.push(e.destination.url));
      addEventListener('beforeunload', () => heard.push('unload'));
      const real = document.createElement; document.createElement = (...a) => { heard.push('made'); return real.apply(document, a); };
      HTMLAnchorElement.prototype.click = () => heard.push('click');
      let turn = 0; const t = setInterval(() => { if ((turn += 1) > 60) clearInterval(t); else frames[0].location = '/next?' + turn; }, 10);
      </script>`);
    expect(seen).toMatchObject({ files: ['judged'], tabs: [SHOP] });
    expect(await w.page().evaluate('heard')).toEqual([]);
    await expect.poll(() => w.page().frames()[1]?.url()).toContain('/next?');
  });

  describe('a button that gives a file', () => {
    const BUTTON = `<button onclick="location.href='/file'">Report</button>`;
    const WINDOW = `<button onclick="window.open('/file')">Report</button>`;
    /** Begins right before the click, and goes on for four seconds. */
    const other = (how: string) =>
      `<script>window.go = () => { let left = 100; const again = setInterval(() => {
        if ((left -= 1) === 0) clearInterval(again);
        ${how} }, 40); };</script>`;
    const link = `const a = document.createElement('a'); a.href = 'http://ads.test/own'; a.download = ''; a.click();`;

    it.each([
      ['in the tab', BUTTON],
      ['in a new tab', WINDOW],
      [
        'in a link with its own tab',
        '<button onclick="l.click()">Report</button><a id=l target=_blank href="/file"></a>',
      ],
    ])('%s gives it', async (_how, button) => {
      expect(await get(button)).toMatchObject({ files: ['judged'], tabs: [SHOP] });
    });

    it.each([
      ['a link of its own', BUTTON, link],
      ['its own address', BUTTON, `location.href = 'http://ads.test/own';`],
      [
        'a frame in it',
        BUTTON,
        `const f = document.createElement('iframe'); f.src = '/own'; document.body.append(f);`,
      ],
      ['a new tab', BUTTON, `window.open('/own');`],
      ['a new tab, as the page does', WINDOW, `window.open('/own');`],
    ])('a frame of another site with %s does not give its file', async (_how, button, how) => {
      answers('http://ads.test/own', attached('own.txt'), 'own');
      w.sites['ads.test/ad'] = other(how);
      const { answer, files } = await get(`${button}<iframe src="http://ads.test/ad"></iframe>`);
      expect(files).toEqual(answer.startsWith('Saved') ? ['judged'] : []);
    });
  });
});
