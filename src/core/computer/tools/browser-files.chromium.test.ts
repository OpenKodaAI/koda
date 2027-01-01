import type { ServerResponse } from 'node:http';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { installedChromium } from '../browser/chromium-fixture';
import { refOf, toolWorld, type ToolWorld } from './browser-fixture';

const executable = installedChromium();
const SHOP = 'http://shop.test/';
const CANARY = 'Kx9-canary-<pass&word>';
const ENTRY = {
  kind: 'login',
  label: 'Shop',
  allowedOrigins: ['http://shop.test'],
  requestedByAgent: null,
  value: JSON.stringify({ username: 'ada', password: CANARY }),
};
const REF = 'secret://sec_01JM0CK0000000000000000001';

describe.skipIf(executable === null)('files and secrets of a page', { timeout: 60_000 }, () => {
  let w: ToolWorld;
  beforeEach(async () => {
    w = await toolWorld(migratedTestDb(), executable ?? '');
  });
  afterEach(() => w.close());

  const open = (body: string, url = SHOP, run = 1) => {
    w.sites[url.slice('http://'.length)] = body;
    return w.call('browser_open', { url }, run);
  };
  const failure = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );
  const file = (name: string, content: string) => (_: unknown, reply: ServerResponse) => {
    reply.setHeader('content-disposition', `attachment; filename="${name}"`);
    reply.end(content);
  };
  const leftovers = () => {
    try {
      return readdirSync(join(w.dir, 'browser-downloads'), {
        recursive: true,
        withFileTypes: true,
      }).filter((entry) => entry.isFile());
    } catch {
      return [];
    }
  };

  it('L08 AC 30: a file comes only from browser_download, on its own', async () => {
    w.sites['shop.test/report'] = file('report.txt', 'DATA');
    const page = await open(
      `<a href="/report">Report</a><button onclick="location='/report'">Send report</button>
       <script>if (location.hash) location = '/report'</script>`,
    );
    // A click on the same link saves nothing.
    await w.call('browser_click', { ref: refOf(page, '"Report"') });
    expect(w.files).toEqual([]);
    const plain = await w.prepare('browser_download', { ref: refOf(page, '"Report"') });
    expect(plain.operation.declared).toEqual(['write']);
    expect((await plain.go()).text).toContain('Saved "downloads/report.txt" (4 bytes) as art_1');
    expect(w.files).toMatchObject([{ name: 'report.txt', bytes: Buffer.from('DATA') }]);
    // A button does what its page wants, so it is asked about as a click with its words.
    const button = await w.prepare('browser_download', { ref: refOf(page, 'Send report') });
    expect(button.operation.declared).toEqual(
      expect.arrayContaining(['write', 'computer', 'send']),
    );
    await expect.poll(leftovers).toEqual([]);
  });

  it('L23 §3.2: a download over the limit stops at once and leaves nothing', async () => {
    w.state.maxFileBytes = 100_000;
    let ended = false;
    w.sites['shop.test/endless'] = (_request, reply) => {
      reply.setHeader('content-disposition', 'attachment; filename=big.txt');
      reply.on('close', () => {
        ended = true;
      });
      const send = async () => {
        while (!ended) {
          reply.write(Buffer.alloc(50_000));
          await sleep(5);
        }
      };
      void send();
    };
    const page = await open('<a href="/endless">Big</a>');
    const error = await failure(w.call('browser_download', { ref: refOf(page, 'Big') }));
    expect(error).toMatchObject({ code: 'browser.download_too_large' });
    expect(w.files).toEqual([]);
    await expect.poll(() => ended).toBe(true);
    await expect.poll(leftovers).toEqual([]);
  });

  it('a link that gives no file says so, and Stop ends a download that hangs', async () => {
    w.sites['shop.test/hang'] = (_request, reply) => {
      reply.setHeader('content-disposition', 'attachment; filename=slow.txt');
      reply.write('x');
    };
    const page = await open('<a href="/hang">Slow</a>');
    const stop = new AbortController();
    const call = await w.prepare('browser_download', { ref: refOf(page, 'Slow') }, 1, stop.signal);
    const ended = failure(call.go());
    await sleep(300);
    stop.abort('stop');
    expect(await ended).toMatchObject({ code: 'rpc.cancelled' });
    await expect.poll(leftovers).toEqual([]);
  });

  it('two runs download at the same time and each gets its own file', async () => {
    w.sites['shop.test/one'] = file('same.txt', 'one');
    w.sites['shop.test/two'] = file('same.txt', 'two');
    const first = await open('<a href="/one">Get</a>');
    const second = await open('<a href="/two">Get</a>', SHOP, 2);
    await Promise.all([
      w.call('browser_download', { ref: refOf(first, 'Get') }, 1),
      w.call('browser_download', { ref: refOf(second, 'Get') }, 2),
    ]);
    expect(w.files.map(({ bytes }) => bytes.toString()).sort()).toEqual(['one', 'two']);
  });

  it('L23 AC 40: an upload asks each time, and a file that changed is not sent', async () => {
    const page = await open('<input type=file aria-label=Plan>');
    const args = { ref: refOf(page, 'Plan'), artifactId: 'art_1' };
    const upload = await w.prepare('browser_upload', args);
    expect(upload.operation.declared).toEqual(expect.arrayContaining(['computer', 'send']));
    expect(upload.computer()).toMatchObject({ askAlways: true, grantOffered: false });
    expect(upload.operation.target).toBe('plan.txt (8) · "Plan" (button) · shop.test');
    await upload.go();
    const name = () => w.page().evaluate(`document.querySelector('input').files[0]?.name ?? null`);
    expect(await name()).toBe('plan.txt');
    await w.page().evaluate(`document.querySelector('input').value = ''`);
    const again = await w.prepare('browser_upload', args);
    w.state.upload = { ...w.state.upload, bytes: Buffer.from('another') };
    expect(await failure(again.go())).toMatchObject({ code: 'tool.stale_file' });
    expect(await name()).toBeNull();
    await expect(w.prepare('browser_upload', { ref: args.ref })).rejects.toThrow();
  });

  it('a click never chooses a file and never opens a window of the system', async () => {
    const page = await open('<input type=file aria-label=Plan>');
    const click = await w.prepare('browser_click', { ref: refOf(page, 'Plan') });
    expect(await failure(click.go())).toMatchObject({ code: 'tool.invalid_input' });
  });

  it('L23 AC 8: a fill reaches the field and no result, picture, log or model text', async () => {
    w.secrets.set(REF, ENTRY);
    const page =
      await open(`<form><input aria-label=Password type=password><input aria-label=Copy></form>
      <p id=out></p><script>
        document.querySelector('input').addEventListener('input', (e) => {
          document.querySelector('#out').textContent = 'You typed ' + e.target.value;
          document.title = e.target.value;
          document.querySelectorAll('input')[1].value = e.target.value;
        });</script>`);
    const fill = await w.prepare('browser_fill_secret', {
      ref: refOf(page, 'Password'),
      secret_ref: REF,
    });
    expect(fill.computer()).toMatchObject({ askAlways: true, grantOffered: false });
    expect(fill.operation.target).toBe('Shop: password · "Password" (textbox) · shop.test');
    // Before the answer the value was not even read.
    expect(w.given).toEqual([]);
    const done = await fill.go();
    expect(await w.page().evaluate(`document.querySelector('input').value`)).toBe(CANARY);
    const seen = [
      done.text,
      await w.call('browser_snapshot'),
      await w.call('browser_extract'),
      await w.call('browser_tabs', { op: 'list' }),
      JSON.stringify(w.actions),
      JSON.stringify(w.redactor.redact(`x ${CANARY} y`).text),
    ].join('\n');
    expect(seen).not.toContain('canary');
    expect(seen).toContain('[filled:password]');
    // The picture covers the copy that the script made in another field and in the text too.
    const mask = await w.memories.maskOf('run', w.page());
    expect(mask).toHaveLength(1);
    expect(await mask[0]?.count()).toBe(3);
  });

  it('L23 AC 8: nothing copies out of a filled page until it shows another site', async () => {
    w.secrets.set(REF, ENTRY);
    w.sites['shop.test/leak'] = file('leak.txt', `the password is ${CANARY}`);
    const page = await open('<input aria-label=Password type=password><a href="/leak">Leak</a>');
    const refused = async (keys: string, code: string) =>
      expect(await failure(w.call('browser_press', { keys }))).toMatchObject({ code });
    await refused('Control+C', 'tool.invalid_input');
    await w.call('browser_fill_secret', { ref: refOf(page, 'Password'), secret_ref: REF });
    for (const keys of ['Control+C', 'Meta+c', 'Control+X', 'Control+Insert', 'Shift+Delete'])
      await refused(keys, 'browser.filled_page_copy');
    await refused('Control+V', 'tool.invalid_input');
    await w.call('browser_press', { keys: 'Control+A' });
    expect(await failure(w.call('browser_download', { ref: refOf(page, 'Leak') }))).toMatchObject({
      code: 'browser.filled_page_copy',
    });
    expect(w.files).toEqual([]);
    // Another page of the same site can show it again. Another site cannot.
    await open(
      `welcome, ${CANARY.replace('<', '&lt;').replace('&w', '&amp;w')}`,
      'http://shop.test/in',
    );
    const inside = await w.call('browser_snapshot');
    expect(inside).toContain('[filled:password]');
    await refused('Control+C', 'browser.filled_page_copy');
    await open('other', 'http://other.test/');
    await refused('Control+C', 'tool.invalid_input');
    expect(w.redactor.redact(CANARY).text).toBe(CANARY);
  });

  it('L23 AC 7: the frame of the field decides, before the question and at the write', async () => {
    w.secrets.set(REF, ENTRY);
    w.sites['evil.test/'] = '<input aria-label=Password type=password>';
    w.sites['shop.test/login'] = '<input aria-label=Password type=password>';
    const fill = (page: string, frame: string) =>
      w.prepare('browser_fill_secret', { ref: refOf(page, frame), secret_ref: REF });
    // The page is the right one and the frame is not.
    const foreign = await open('<iframe src="http://evil.test/"></iframe>');
    const refused = await fill(foreign, 'Password');
    expect(refused.operation.declared).toEqual(['read']);
    expect(await failure(refused.go())).toMatchObject({
      code: 'browser.credential_origin_mismatch',
    });
    // A frame without an address of its own.
    const blank = await open(
      `<iframe srcdoc="<input aria-label=Password type=password>"></iframe>`,
    );
    expect(await failure((await fill(blank, 'Password')).go())).toMatchObject({
      code: 'browser.credential_origin_mismatch',
    });
    // The right frame in a foreign page.
    const inner = await open(
      '<iframe src="http://shop.test/login"></iframe>',
      'http://evil.test/top',
    );
    const good = await fill(inner, 'Password');
    // It navigates between the question and the write.
    await w.page().evaluate(`document.querySelector('iframe').src = 'http://evil.test/'`);
    await expect
      .poll(() =>
        w
          .page()
          .frames()
          .some((f) => f.url() === 'http://evil.test/'),
      )
      .toBe(true);
    expect(await good.go()).toMatchObject({ isError: true });
    expect(w.given).toEqual([]);
    const allowed = await fill(
      await open('<iframe src="http://shop.test/login"></iframe>', 'http://evil.test/top'),
      'Password',
    );
    await allowed.go();
    expect(w.given).toEqual([REF]);
  });

  it('L23 AC 37: the person gets the page, and the model gets it back as they left it', async () => {
    await open('<h1>Are you a robot?</h1>');
    let release: (() => void) | undefined;
    const requests: unknown[] = [];
    w.state.takeOver = (_id, { signal: _signal, ...request }) => {
      requests.push(request);
      return new Promise((resolve) => {
        release = () => resolve({ takenOverMs: 65_000 });
      });
    };
    const call = await w.prepare('browser_take_over', {
      reason: 'Solve the puzzle',
      kind: 'captcha',
    });
    const going = call.go();
    await expect.poll(() => release !== undefined).toBe(true);
    // No tool acts meanwhile, and the person changes the page.
    expect(w.actions.at(-1)?.name).toBe('open');
    await w.page().evaluate(`document.body.innerHTML = '<h1>Welcome</h1>'`);
    release?.();
    const { text } = await going;
    expect(requests).toEqual([
      {
        reasonKey: 'computer.takeover.captcha',
        reason: 'Solve the puzzle',
        url: 'http://shop.test/',
      },
    ]);
    expect(text).toContain('The person is done after 65 seconds.');
    expect(text).toContain('heading "Welcome"');
  });
});
