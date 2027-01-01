import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { ARTIFACT_CSP } from '@koda/contracts/security/frame-csp';
import { TEST_TLS } from '../../test/fake-provider-http';
import { expect, test, type Direct } from './fixtures';
import { goTo, pair } from './phone';

/** Documents of agents on a phone, inside the static page of the shell (L24 §5.12, R4920). */

const PAGE = `<!doctype html><html><body><h1>Morning</h1><button>Count</button><script>
let count = 0;
document.querySelector('h1').textContent = 'Morning has run';
document.querySelector('button').onclick = (event) => (event.target.textContent = 'Count ' + ++count);
</script></body></html>`;

/** Opens the page of an agent and gives the frame that has it. */
async function open(page: Page, { first }: Direct) {
  await pair(page, first.client, { scopes: ['read'] });
  const path = join(first.agent.storage.outputDir, 'workshop.html');
  await writeFile(path, PAGE);
  const { id } = (await first.client.artifacts.track({ agentId: first.agent.id, path })).value;
  const outer = page.locator('main iframe, [role="dialog"] iframe').first();
  const inner = outer.contentFrame().locator('iframe');
  /** A new frame with the document, whatever became of the one before. */
  async function show() {
    await goTo(page, '/home');
    await expect(page.locator('iframe')).toHaveCount(0);
    await goTo(page, `/agents/${first.agent.id}?section=artifacts&artifact=${id}`);
    await expect(outer).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(outer).toHaveAttribute('src', './frame.html');
    await expect(inner).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(inner.contentFrame().getByRole('heading')).toHaveText('Morning has run');
    const frame = page.frames().find((one) => one.url() === 'about:srcdoc');
    if (!frame) throw new Error('no document');
    return { frame };
  }
  return { outer, inner, show, ...(await show()) };
}

test('L24 AC 34: a page of an agent runs its scripts in an opaque frame, and reaches nothing', async ({
  page,
  direct,
}) => {
  const { origin } = direct.front;
  const { inner, frame, show } = await open(page, direct);
  await inner.contentFrame().getByRole('button').click();
  await expect(inner.contentFrame().getByRole('button')).toHaveText('Count 1');

  // What reached the server, and what the browser sent or would have sent to anybody: a request that
  // the policy refused ends with `csp` before it has a name to look up.
  const { asked } = direct.front;
  asked.length = 0;
  const sent: string[] = [];
  const note = (url: string) => {
    if (!/^(?:data|about|blob):/.test(url) && url !== `${origin}/frame.html`) sent.push(url);
  };
  page.context().on('requestfinished', (request) => note(request.url()));
  page.context().on('requestfailed', (request) => {
    const why = request.failure()?.errorText ?? '';
    if (why !== 'csp') note(`${request.url()} ${why}`);
  });
  const inside = await frame.evaluate(async (home) => {
    const fails = async (work: () => unknown) => {
      try {
        await work();
        return false;
      } catch {
        return true;
      }
    };
    const loads = (tag: 'img' | 'script' | 'video', src: string) =>
      new Promise<boolean>((done) => {
        const one = document.createElement(tag);
        one.addEventListener('error', () => done(false));
        one.addEventListener(tag === 'video' ? 'loadeddata' : 'load', () => done(true));
        one.src = src;
        document.body.append(one);
      });
    const pixel = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
    const form = Object.assign(document.createElement('form'), { action: `${home}/form` });
    document.body.append(form);
    form.submit();
    for (const src of [`${home}/`, `${home}/frame.html`, 'https://example.com/'])
      document.body.append(Object.assign(document.createElement('iframe'), { src }));
    navigator.sendBeacon(`${home}/beacon`, 'x');
    return {
      policy: document.head.firstElementChild?.getAttribute('content'),
      origin: self.origin,
      fetches: await Promise.all(
        [home, 'https://example.com/', 'http://127.0.0.1:1/'].map((url) => fails(() => fetch(url))),
      ),
      socket: await fails(() => {
        const socket = new WebSocket(`${home.replace('https', 'wss')}/rpc`);
        return new Promise((done, failed) => {
          socket.onopen = done;
          socket.onerror = failed;
        });
      }),
      own: await loads('img', pixel),
      pictures: await Promise.all(
        [`${home}/icon.svg`, 'https://example.com/x.png'].map((url) => loads('img', url)),
      ),
      media: await loads('video', `${home}/x.mp4`),
      script: await loads('script', `${home}/sw.js`),
      localStorage: await fails(() => localStorage.getItem('x')),
      indexedDB: await fails(() => indexedDB.open('x')),
      caches: await fails(() => caches.keys()),
      cookie: await fails(() => document.cookie),
      parent: await fails(() => parent.document.title),
      app: await fails(() => parent.parent.document.title),
      window: window.open(`${home}/window`) === null,
      top: await fails(() => {
        parent.parent.location.href = `${home}/top`;
      }),
      above: await fails(() => {
        parent.location.href = `${home}/above`;
      }),
      rtc: typeof RTCPeerConnection,
    };
  }, origin);
  expect(inside).toEqual({
    ...{ policy: ARTIFACT_CSP, origin: 'null', fetches: [true, true, true], socket: true },
    ...{ own: true, pictures: [false, false], media: false, script: false },
    ...{ localStorage: true, indexedDB: true, caches: true, cookie: true },
    ...{ parent: true, app: true, window: true, top: true, above: true, rtc: 'undefined' },
  });
  expect(page.context().pages()).toHaveLength(1);
  await expect(inner.contentFrame().getByRole('heading')).toHaveText('Morning has run');

  expect(asked).toEqual([]);
  expect(sent).toEqual([]);

  // Its own window goes nowhere either. Its address would carry what the document shows.
  const targets = [`${origin}/leak?x=1`, `${origin}/frame.html?x=1`, 'https://example.com/?x=1'];
  for (const [at, to] of [...targets, `${origin}/save?x=1`].entries()) {
    const now = at === 0 ? frame : (await show()).frame;
    await now
      .evaluate(
        ([url, save]) => {
          if (!save) return void (location.href = url);
          const link = Object.assign(document.createElement('a'), { href: url, download: 'x' });
          document.body.append(link);
          link.click();
        },
        [to, at === targets.length] as const,
      )
      .catch(() => undefined);
    // The browser has an empty page of its own for what it refused.
    await expect(inner.contentFrame().getByRole('heading')).toHaveCount(0);
  }
  // Only the page of the shell, once for each time that the document was shown again.
  expect(asked).toEqual(targets.map(() => '/frame.html'));
  // The app asks for its own icon again when its address changes.
  expect(sent.filter((url) => url !== `${origin}/icon.svg`)).toEqual([]);
  expect(page.url()).toContain(`${origin}/#/agents/`);
});

test('L24 §5.12: the static page takes one document, and only of the app around it', async ({
  page,
  direct,
}) => {
  const { outer, inner, frame } = await open(page, direct);
  await outer.evaluate((element: HTMLIFrameElement) => {
    const html = '<h1>Second</h1>';
    element.contentWindow?.postMessage({ kodaFrame: 'document', title: 'x', html }, '*');
  });
  // An empty static page, and a document of an agent that knows where it is.
  await page.evaluate(async () => {
    const other = document.createElement('iframe');
    other.id = 'other';
    other.setAttribute('sandbox', 'allow-scripts');
    other.src = './frame.html';
    const ready = new Promise((done) =>
      addEventListener('message', ({ source }) => source === other.contentWindow && done(true)),
    );
    document.body.append(other);
    await ready;
  });
  await frame.evaluate(() => {
    const app = parent.parent;
    for (let at = 0; at < app.length; at += 1)
      app[at]?.postMessage({ kodaFrame: 'document', title: 'x', html: '<h1>Strange</h1>' }, '*');
  });
  const other = page.locator('#other');
  // Messages to one window keep their order, so an answer to a later one is an answer to all.
  await other.evaluate((element: HTMLIFrameElement) => {
    const html = '<h1>Of the app</h1>';
    element.contentWindow?.postMessage({ kodaFrame: 'document', title: 'x', html }, '*');
  });
  const shown = other.contentFrame().locator('iframe');
  await expect(shown.contentFrame().getByRole('heading')).toHaveText('Of the app');
  await expect(shown).toHaveCount(1);
  await expect(inner).toHaveCount(1);
  await expect(inner.contentFrame().getByRole('heading')).toHaveText('Morning has run');
});

test('L24 §5.12: no strange page gets the static page into a frame', async ({ page, direct }) => {
  const address = `${direct.front.origin}/frame.html`;
  const answer = await page.request.get(address, { ignoreHTTPSErrors: true }).catch(() => null);
  if (answer) expect(answer.headers()['x-frame-options']).toBe('SAMEORIGIN');
  const strange = createServer((_, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<script>onmessage = () => (document.title = 'heard')</script>
      <iframe src="${address}"></iframe><iframe src="${address}" sandbox="allow-scripts"></iframe>`);
  }).listen(0, '127.0.0.1');
  await once(strange, 'listening');
  try {
    const refused: string[] = [];
    page.on('console', (message) => void refused.push(message.text()));
    const { port } = strange.address() as AddressInfo;
    await page.goto(`http://${TEST_TLS.host}:${port.toString()}/`);
    await expect
      .poll(() => refused.filter((text) => text.includes('frame-ancestors')).length)
      .toBe(2);
    expect(await page.title()).toBe('');
    for (const frame of page.frames().slice(1)) expect(frame.url()).not.toContain('frame.html');
  } finally {
    strange.close();
  }
});
