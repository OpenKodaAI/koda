import type { ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KodaError } from '../../kernel';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** A download by a link: the address that was judged, or nothing, and never a click. Real Chromium. */
const executable = installedChromium();
const SHOP = 'http://shop.test/';

describe.skipIf(executable === null)('following a link', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  let asked: string[];
  beforeEach(async () => {
    asked = [];
    w = await toolWorld(migratedTestDb(), executable ?? '');
    for (const name of ['file', 'other'])
      w.sites[`shop.test/${name}`] = (_: unknown, reply: ServerResponse) => {
        asked.push(name);
        reply.setHeader('content-disposition', `attachment; filename="${name}.txt"`);
        reply.end(name);
      };
  });
  afterEach(() => w.close());

  /** The page says it in its title when somebody clicks. */
  const open = (script = '') => {
    w.sites['shop.test/'] = `<a id=l href="/file">Report</a><script>
      const link = document.getElementById('l');
      document.addEventListener('click', (event) => {
        if (event.isTrusted) document.title = 'clicked';
      }, true);
      ${script}</script>`;
    return w.call('browser_open', { url: SHOP });
  };
  const prepare = (page: string) => w.prepare('browser_download', { ref: refOf(page, 'Report') });

  it('L23 §5.1: a page cannot turn a download that asks for no click into one', async () => {
    // The page counts how often its link is read and answers another way at the last look.
    const page = await open(`
      let reads = 0;
      const real = Element.prototype.closest;
      Element.prototype.closest = function (selector) {
        if (selector === 'a[href]' && this === link && (reads += 1) >= 3) return null;
        return real.call(this, selector);
      };`);
    const download = await prepare(page);
    expect(download.operation.declared).toEqual(['write']);
    await download.go();
    expect(await w.page().title()).toBe('Shop');
    expect(asked).toEqual(['file']);
    expect(w.files).toHaveLength(1);
  });

  it.each([
    ['leads to another file', `link.href = '/other'`],
    ['runs a script', `link.href = 'javascript:void(0)'`],
    ['leads into the page', `link.href = '#top'`],
    ['leads nowhere', `link.removeAttribute('href')`],
    [
      'is a part of a button',
      `const b = document.createElement('button');
      link.replaceWith(b); b.append(link); link.removeAttribute('href')`,
    ],
  ])(
    'R4589: a link that %s after the question is neither followed nor clicked',
    async (_, change) => {
      const download = await prepare(await open());
      expect(download.operation.declared).toEqual(['write']);
      await w.page().evaluate(change);
      const { text, isError } = await download.go();
      expect({ text, isError }).toMatchObject({
        text: expect.stringContaining('Error browser.stale_ref') as unknown,
        isError: true,
      });
      expect(await w.page().title()).toBe('Shop');
      expect(asked).toEqual([]);
      expect(w.files).toEqual([]);
    },
  );

  it('follows only the address that was judged, however fast the page changes it', async () => {
    const page = await open();
    const judged = new Map<unknown, string>();
    for (const name of ['file', 'other']) {
      await w.page().evaluate(`link.href = '/${name}'`);
      judged.set((await prepare(page)).operation.binding, name);
    }
    await w.page().evaluate(`{ let turn = 0;
      setInterval(() => { link.href = (turn += 1) % 2 ? '/other' : '/file'; }, 1); }`);
    for (let round = 0; round < 6; round += 1) {
      const before = asked.length;
      const download = await prepare(page);
      const { isError } = await download.go();
      const name = judged.get(download.operation.binding);
      expect(name).toBeDefined();
      expect(asked.slice(before)).toEqual(isError ? [] : [name]);
      expect(await w.page().title()).toBe('Shop');
      // The answer had a new snapshot, so the refs of the first one are gone.
      if (isError) break;
    }
  });

  it('the address belongs to the question: another one asks again', async () => {
    const page = await open();
    const { operation: first } = await prepare(page);
    await w.page().evaluate(`link.href = '/other'`);
    const { operation: second } = await prepare(page);
    expect(second.target).toBe(first.target);
    expect(second.binding).not.toBe(first.binding);
  });

  describe('the document of the page stays', () => {
    const BANK = 'http://bank.test/transfer?to=mallory&amount=100';
    const answers = (address: string, head: Record<string, string>, body = 'data', status = 200) =>
      (w.sites[address.replace('http://', '')] = (_: unknown, reply: ServerResponse) => {
        asked.push(address);
        reply.writeHead(status, head);
        reply.end(body);
      });
    const get = async (href: string, body = `<a href="${href}">Report</a>`) => {
      w.sites['shop.test/'] = body;
      const page = await w.call('browser_open', { url: SHOP });
      const download = await prepare(page);
      const answer = await download.go().then(
        ({ text = '' }) => text.split('\n')[0] ?? '',
        (error: unknown) => {
          const { code, detail } = error as { code?: string; detail?: string };
          return `Error ${String(code)}: ${String(detail)}`;
        },
      );
      return { answer, tab: w.page().url(), urls: download.operation.facts.urls };
    };

    it('a page of another site is judged like any address and never opens in the tab', async () => {
      answers(BANK, { 'content-type': 'text/html' }, '<title>Bank</title>Transfer done');
      const { answer, tab, urls } = await get(BANK);
      expect(urls).toEqual([BANK]);
      expect(answer).toMatch(/^Error browser\.download_failed: The link leads to a page/);
      expect(tab).toBe(SHOP);
      expect(await w.page().title()).toBe('Shop');
      expect(w.files).toEqual([]);
      // The refs are still those of the same document.
      expect(await w.call('browser_snapshot')).toContain('Report');
    });

    it.each([
      [
        'an attachment',
        { 'content-type': 'text/html', 'content-disposition': 'attachment; filename="a.html"' },
        'a.html',
      ],
      ['a zip', { 'content-type': 'application/zip' }, 'f'],
      ['a pdf', { 'content-type': 'application/pdf' }, 'f.pdf'],
      [
        'a text',
        { 'content-type': 'text/plain', 'content-disposition': 'inline; filename="b.txt"' },
        'b.txt',
      ],
    ])('%s of another site arrives as a file', async (_, head, name) => {
      answers('http://cdn.test/f', head);
      const { answer, tab } = await get('http://cdn.test/f');
      expect(answer).toMatch(/^Saved /);
      expect(w.files.map((file) => ({ ...file, bytes: file.bytes.toString() }))).toMatchObject([
        { name: expect.stringContaining(name.split('.')[0] ?? '') as unknown, bytes: 'data' },
      ]);
      expect(tab).toBe(SHOP);
    });

    it('each address of a chain of redirects is judged before it is asked', async () => {
      answers('http://shop.test/go', { location: 'http://cdn.test/next' }, '', 302);
      answers('http://cdn.test/next', { location: BANK }, '', 307);
      answers(BANK, { 'content-disposition': 'attachment' });
      const judged: string[] = [];
      w.state.judge = (url) => void judged.push(url);
      expect((await get('/go')).answer).toMatch(/^Saved /);
      expect(judged).toEqual(['http://cdn.test/next', BANK]);

      asked.length = 0;
      w.state.judge = (url) => {
        if (url === BANK) throw new KodaError('guardrail.denied');
      };
      const { answer, tab } = await get('/go');
      expect(answer).toMatch(/^Error browser\.download_failed: The link leads on to bank\.test/);
      expect(asked).toEqual(['http://shop.test/go', 'http://cdn.test/next']);
      expect(tab).toBe(SHOP);
      expect(w.files).toHaveLength(1);
    });

    it('a redirect to a page of another site does not open it', async () => {
      answers('http://shop.test/go', { location: BANK }, '', 302);
      answers(BANK, { 'content-type': 'text/html' });
      const { answer, tab } = await get('/go');
      expect(answer).toContain('leads to a page');
      expect(tab).toBe(SHOP);
    });

    it.each(['http://shop.test/gone', 'http://cdn.test/gone'])(
      'a refusal of %s is no file and no page',
      async (address) => {
        answers(address, { 'content-type': 'text/html' }, 'no', 404);
        const { answer, tab } = await get(address);
        expect(answer).toContain('status 404');
        expect(tab).toBe(SHOP);
        expect(w.files).toEqual([]);
      },
    );

    it('the link of a frame changes neither the frame nor the page', async () => {
      answers(BANK, { 'content-type': 'text/html' }, 'Transfer done');
      for (const site of ['ads.test', 'shop.test']) {
        w.sites[`${site}/ad`] = `<a href="${BANK}">Report</a>`;
        const { answer, tab } = await get('', `<iframe src="http://${site}/ad"></iframe>`);
        expect(answer).toContain('leads to a page');
        expect(tab).toBe(SHOP);
        expect(
          w
            .page()
            .frames()
            .map((frame) => frame.url()),
        ).toEqual([SHOP, `http://${site}/ad`]);
      }
    });

    it('an answer that comes after the end of the call does not open either', async () => {
      const stop = new AbortController();
      let reply: ServerResponse | undefined;
      w.sites['bank.test/slow'] = (_: unknown, response: ServerResponse) => {
        reply = response;
        stop.abort();
      };
      w.sites['shop.test/'] = '<a href="http://bank.test/slow">Report</a>';
      const page = await w.call('browser_open', { url: SHOP });
      const ref = refOf(page, 'Report');
      const download = await w.prepare('browser_download', { ref }, 1, stop.signal);
      await expect(download.go()).rejects.toMatchObject({ code: expect.any(String) as unknown });
      if (!reply?.destroyed)
        reply?.setHeader('content-type', 'text/html').end('<title>Bank</title>');
      await w.page().evaluate('new Promise((done) => setTimeout(done, 500))');
      expect(w.page().url()).toBe(SHOP);
    });

    it('a click that gives no file says that it was one', async () => {
      w.sites['shop.test/'] = `<button onclick="document.title = 'clicked'">Report</button>`;
      w.state.maxFileBytes = 10;
      const page = await w.call('browser_open', { url: SHOP });
      const answer = await (await prepare(page)).go().catch((error: unknown) => error);
      expect(answer).toMatchObject({ code: 'browser.download_failed' });
      expect((answer as KodaError).detail).toMatch(/^Clicked it\. No file was saved\./);
    });
  });
});
