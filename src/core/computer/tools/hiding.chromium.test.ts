import type { ServerResponse } from 'node:http';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

/** What the model reads and sees of a page that holds a value of the vault. Real Chromium. */
const executable = installedChromium();
const SHOP = 'http://shop.test/';
const PASSWORD = 'Kx9-canary-pass-word';
const CARD = '4111111111111111';
const SECRET = 'secret://sec_01JM0CK0000000000000000001';

describe.skipIf(executable === null)('hiding a filled value', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
    w.secrets.set(SECRET, {
      kind: 'login',
      label: 'Shop',
      allowedOrigins: ['http://shop.test'],
      requestedByAgent: null,
      value: JSON.stringify({ username: CARD, password: PASSWORD }),
    });
  });
  afterEach(() => w.close());

  const open = (body: string, url = SHOP) => {
    w.sites[url.slice('http://'.length)] = body;
    return w.call('browser_open', { url });
  };
  const fill = (page: string, name: string, field = 'password') =>
    w.call('browser_fill_secret', { ref: refOf(page, name), secret_ref: SECRET, field });
  /** Everything that says something about the page. */
  const everything = async () =>
    [
      await w.call('browser_snapshot'),
      await w.call('browser_extract'),
      await w.call('browser_tabs', { op: 'list' }),
    ].join('\n');
  /** What the picture that the model gets really covers, by the color of its cover. */
  const covered = async (ids: string[]) => {
    await w.call('browser_screenshot');
    const { data, info } = await sharp(w.pictures.at(-1)?.bytes)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const found: string[] = [];
    for (const id of ids) {
      const box = await w.page().locator(`#${id}`).boundingBox();
      if (!box) throw new Error(id);
      const [x, y] = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
      const at = (y * info.width + x) * info.channels;
      if (data.subarray(at, at + 3).equals(Buffer.from([255, 0, 255]))) found.push(id);
    }
    return found;
  };

  it('L23 AC 8: a filled field shows its part, also after a key took a character away', async () => {
    const page = await open(
      `<input aria-label=Password type=password><input aria-label=Note value=mine>
       <button onclick="document.querySelector('input').type='text'">Show</button><p id=echo></p>
       <script>document.querySelector('input').addEventListener('input', (e) => {
         document.getElementById('echo').textContent = 'Now: ' + e.target.value;
       })</script>`,
    );
    await fill(page, 'Password');
    await w.call('browser_click', { ref: refOf(page, 'Show') });
    const visible = await w.call('browser_snapshot');
    expect(visible).toMatch(/"Password" (?:\[\w+\] )?\[ref=\w+\]: \[filled:password\]/);
    expect(visible).toMatch(/"Note" \[ref=\w+\]: \[hidden\]/);
    await w.call('browser_click', { ref: refOf(visible, 'Password') });
    await w.call('browser_press', { keys: 'Home' });
    await w.call('browser_press', { keys: 'Delete' });
    expect(await w.page().inputValue('input')).toBe(PASSWORD.slice(1));
    const after = await everything();
    expect(after).not.toContain(PASSWORD.slice(1));
    expect(after).toContain('Now: [filled:password]');
  });

  it('L23 AC 8: a value that the page prints in groups is hidden in text and in a picture', async () => {
    const page = await open(
      `<input id=n aria-label=Number><p id=preview></p><div id=parts style="display:flex"></div>
       <p id=other>Card number</p><script>
         document.querySelector('input').addEventListener('input', (e) => {
           const groups = e.target.value.replace(/\\D/g, '').match(/.{1,4}/g) ?? [];
           e.target.value = groups.join(' ');
           document.getElementById('preview').textContent = 'Card ' + groups.join('-');
           document.getElementById('parts').innerHTML = groups.map((g, i) => '<b id=g' + i + '>' + g + '</b>').join('');
           document.title = groups.join('.');
         });</script>`,
    );
    await fill(page, 'Number', 'username');
    expect(await w.page().inputValue('input')).toBe('4111 1111 1111 1111');
    const after = await everything();
    expect(after).not.toMatch(/4111|1111/);
    expect(after).toContain('Card [filled:username]');
    const values = ['n', 'preview', 'g0', 'g1', 'g2', 'g3'];
    expect(await covered([...values, 'other'])).toEqual(values);
  });

  it('L23 AC 8: the cut of a title, an address or a dialog comes after the hiding', async () => {
    const page = await open(
      `<input aria-label=Password type=password><button>Go</button><script>
        const field = document.querySelector('input');
        document.querySelector('button').onclick = () => {
          const pad = (size) => 'x'.repeat(size - 10);
          document.title = pad(300) + field.value;
          history.pushState({}, '', '/' + pad(1_983) + field.value);
          alert(pad(500) + field.value);
        };</script>`,
    );
    await fill(page, 'Password');
    const after = [
      await w.call('browser_click', { ref: refOf(page, 'Go') }),
      await everything(),
    ].join('\n');
    expect(after).toContain('opened a dialog');
    expect(after).not.toContain(PASSWORD.slice(0, 6));
  });

  it('L23 AC 8: a long name of a button holds no part of the value', async () => {
    const page = await open(
      `<input aria-label=Password type=password><button>Go</button><script>
        document.querySelector('input').addEventListener('input', (e) => {
          document.querySelector('button').textContent = 'x'.repeat(290) + e.target.value;
        });</script>`,
    );
    await fill(page, 'Password');
    const button = refOf(await w.call('browser_snapshot'), 'xxxx');
    const click = await w.prepare('browser_click', { ref: button });
    expect(click.operation.target).toContain('xxxx');
    await click.go();
    const hidden = await w.memories.of(w.page()).clip(`${'x'.repeat(290)}${PASSWORD}`, 300);
    expect(hidden).toBe(`${'x'.repeat(290)}[filled:pa`);
  });

  it('L23 AC 8: the next page of the site can print it again, and another site gets nothing', async () => {
    w.sites['ads.test/ad'] = '<p>an advertisement</p>';
    const page = await open('<input aria-label=Password type=password>');
    await fill(page, 'Password');
    await open(
      `<input id=again aria-label=User value="${PASSWORD}"><p id=text>Hello ${PASSWORD}</p>
       <p id=welcome>Welcome</p><iframe src="http://ads.test/ad"></iframe>`,
      'http://shop.test/failed',
    );
    expect(await everything()).not.toContain(PASSWORD);
    expect(await covered(['again', 'text', 'welcome'])).toEqual(['again', 'text']);
    // Only the frames of the site can show it, so only they are asked.
    expect(await w.memories.maskOf('run', w.page())).toHaveLength(1);
  });

  it('L23 AC 8: another tab and a frame without an address hide the value too', async () => {
    const page = await open(
      `<input aria-label=Password type=password><iframe id=copy></iframe><script>
        document.querySelector('input').addEventListener('input', (e) => {
          document.getElementById('copy').srcdoc = '<p>' + e.target.value.replaceAll('-', ' ') + '</p>';
        });</script>`,
    );
    await fill(page, 'Password');
    await w.page().frameLocator('#copy').locator('p').waitFor();
    expect(await everything()).toContain('[filled:password]');
    expect(await covered(['copy'])).toEqual([]);
    const inside = (await w.memories.maskOf('run', w.page())).map((one) => one.count());
    expect(await Promise.all(inside)).toEqual([1, 1]);
    w.sites['shop.test/account'] = `<p id=text>${PASSWORD.replaceAll('-', ' ')}</p>`;
    await w.call('browser_tabs', { op: 'open', url: 'http://shop.test/account' });
    const other = await everything();
    expect(other).toContain('/account');
    expect(other).not.toMatch(/canary/);
    expect(await covered(['text'])).toEqual(['text']);
  });

  it('the value of a password field is hidden whatever role or place the page gives it', async () => {
    const page = await open(
      `<input aria-label=Plain type=password value=hunter-one style="pointer-events:none">
       <input aria-label=Link role=link type=password value=hunter-two>
       <input aria-label=Open value=visible>`,
    );
    expect(page).not.toMatch(/hunter/);
    expect(page).toContain('visible');
  });

  it('L23 AC 8: no address of the history and no name of a file carries the value', async () => {
    w.sites['shop.test/file'] = (_: unknown, reply: ServerResponse) => {
      reply.setHeader('content-disposition', `attachment; filename="${PASSWORD}.txt"`);
      reply.end('nothing');
    };
    const page = await open(
      `<form action="/find"><input name=q aria-label=Password type=password><button>Find</button></form>
       <a href="/file">Report</a>`,
    );
    await fill(page, 'Password');
    const save = await w.prepare('browser_download', { ref: refOf(page, 'Report') });
    await expect(save.go()).rejects.toMatchObject({ code: 'browser.filled_page_copy' });
    expect(w.files).toEqual([]);
    await w.page().evaluate(`history.replaceState({}, '', '/?q=${PASSWORD}')`);
    w.sites['shop.test/next'] = 'next';
    await w.page().goto('http://shop.test/next');
    const back = await w.prepare('browser_back', {});
    expect(back.operation.target).toBe('http://shop.test/?q=[filled:password]');
    expect(JSON.stringify(back.operation)).not.toContain(PASSWORD);
  });

  it('L23 AC 8: a page that comes back after another site shows no value either', async () => {
    const page = await open('<input id=n aria-label=Number autocomplete=on><p>text</p>');
    await fill(page, 'Number', 'username');
    await open('other', 'http://other.test/');
    const back = await w.call('browser_back');
    expect(back).not.toContain(CARD);
    // The browser remembers what a field held, and may put it back after the page is there. On the
    // Macs of the hosted jobs it often does not, and then there is nothing to hide.
    if (process.platform === 'linux') {
      await expect.poll(() => w.page().inputValue('#n')).toBe(CARD);
      expect(await w.call('browser_snapshot')).toContain('[filled:username]');
    } else await w.call('browser_snapshot');
    expect(await everything()).not.toContain(CARD);
  });

  it('no picture and no error of the library names the value', async () => {
    const page = await open('<input aria-label=Password type=password><p>text</p>');
    await fill(page, 'Password');
    const mask = await w.memories.maskOf('run', w.page());
    const text = mask.map(String).join();
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(Buffer.from(PASSWORD).toString('base64').slice(2, 20));
    await w.page().evaluate(`document.querySelector('input').remove()`);
    await w.call('browser_screenshot');
    expect(w.pictures).toHaveLength(1);
  });
});
