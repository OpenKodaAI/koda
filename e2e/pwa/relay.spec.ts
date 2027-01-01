import { assertCanaryFreeSync, makeCanary } from '../../test/canaries';
import { TEST_TLS } from '../../test/fake-provider-http';
import { createBrowser } from '../../test/fixtures/m10-push-server';
import { createHome } from './core';
import { expect, test } from './fixtures';
import { textReply, toolCall } from './model';
import { keptBy, pair, ready, say, sidebarButton } from './phone';
import { pushService } from './push';
import { installRelay } from './relay';

/** The packed relay with the built app in it, and a Core whose only way out it is (L24 §5.8). */

let relay: Awaited<ReturnType<typeof installRelay>>;
test.beforeAll(async () => {
  relay = await installRelay();
});
test.afterAll(() => relay.remove());

const relayUrl = () => `https://${TEST_TLS.host}:${relay.port.toString()}`;

/** Where a test is. A step that is not one of the browser says nothing when the time is over. */
let at = '';
// Playwright reads the names out of the first argument.
// eslint-disable-next-line no-empty-pattern
test.afterEach(({}, { status }) => {
  if (status === 'timedOut') console.error(`stopped at: ${at}`);
});

test('L24 AC 22: a phone pairs by its code, chats and gets a push over the relay, which reads nothing', async ({
  page,
  context,
}) => {
  at = 'the start of the Core';
  const push = await pushService();
  const home = await createHome(push.port);
  const cleanup: (() => Promise<unknown>)[] = [() => home.close(), () => push.close()];
  try {
    const { client: desktop, conversationId, agent } = await home.first();
    const { value: set } = await desktop.remote.configure({
      ...{ reach: 'relay', relayUrl: relayUrl() },
    });
    const room = set.relay?.roomId ?? '';
    at = 'the start of the relay';
    const running = await relay.run([room], relay.port);
    cleanup.unshift(() => running.stop());
    await desktop.remote.enable({});

    // Chromium has no push service here. The browser of the test stands in for its address and its
    // keys, and the rest of the way is the real one.
    const browser = createBrowser();
    at = 'the page';
    await context.grantPermissions(['notifications']);
    await context.addInitScript((subscription) => {
      const bytes = (text: string) =>
        Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
          c.charCodeAt(0),
        ).buffer;
      const { endpoint, p256dh, auth } = subscription;
      const made = {
        endpoint,
        getKey: (name: string) => bytes(name === 'auth' ? auth : p256dh),
        unsubscribe: () => Promise.resolve(true),
      };
      let current: typeof made | null = null;
      Object.assign(PushManager.prototype, {
        subscribe: () => Promise.resolve((current = made)),
        getSubscription: () => Promise.resolve(current),
      });
    }, browser.subscription);

    await desktop.settings.set({ key: 'notifications.escalateAfterMinutes', value: 0 });
    at = 'pairing';
    const device = await pair(page, desktop);
    expect(page.url()).toContain(`/r/${room}/`);
    const [question, reply] = [makeCanary(), makeCanary()];
    at = 'the first answer';
    home.replies.push(textReply(['Heard: ', reply]));
    await say(page, conversationId, question);
    await expect(page.getByRole('main').getByText(reply)).toBeVisible();

    at = 'notifications';
    await sidebarButton(page).click();
    await page.getByRole('button', { name: /^Account/ }).click();
    await page.getByRole('menuitem', { name: 'Turn on notifications' }).click();
    await expect
      .poll(async () => (await desktop.remote.push.test({ deviceId: device.id })).value.delivered)
      .toBe(true);
    push.pushed.length = 0;
    await page.keyboard.press('Escape');

    home.replies.push(
      toolCall('write_file', { path: 'note.md', content: '# Note\n' }),
      textReply(['Written.']),
    );
    await say(page, conversationId, `${question} again`);
    await expect(page.getByRole('button', { name: 'Allow once' }).first()).toBeVisible();
    await expect.poll(() => push.pushed.length).toBeGreaterThan(0);
    const [body = Buffer.alloc(0)] = push.pushed;
    const notice = JSON.parse(browser.open(body).toString()) as unknown;
    expect(notice).toMatchObject({ titleKey: expect.any(String), href: expect.any(String) });
    expect(JSON.stringify(notice)).not.toContain(question);

    at = 'the answer of the computer';
    // The computer answers, and the card of the phone follows.
    const [asks] = (await desktop.approvals.list({ kind: 'tool', state: 'pending' })).items;
    if (!asks) throw new Error('nothing asks');
    await desktop.approvals.answer({ approvalId: asks.id, answer: 'allow-once' });
    await expect(page.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
    await expect(page.getByRole('main').getByText('Written.')).toBeVisible();

    const messages = running.seen.filter(({ kind, path }) => kind === 'message' && path.startsWith('/r/')); // prettier-ignore
    expect(new Set(messages.map(({ from }) => from))).toEqual(new Set(['outside', 'relay']));
    const payloads = running.seen.map(({ bytes }) => bytes);
    assertCanaryFreeSync({ markers: [question, reply], payloads: [...payloads, running.said()] });
    const carried = Buffer.concat(messages.map(({ bytes }) => bytes)).toString('latin1');
    for (const word of [
      'sessions',
      'pairing',
      'approvals',
      'changeSeq',
      conversationId,
      agent.id,
      device.id,
    ])
      // prettier-ignore
      expect(carried, word).not.toContain(word);
    // The page around documents of agents is at the path of the room, with the policy of its own.
    at = 'the page around documents';
    const policy = await page.evaluate(async () => {
      const answer = await fetch('./frame.html', { cache: 'reload' });
      return answer.headers.get('content-security-policy');
    });
    expect(policy).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    const said = await page.evaluate(async () => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.src = './frame.html';
      const first = new Promise((done) =>
        addEventListener('message', ({ source, data }) => {
          if (source === frame.contentWindow) done(data);
        }),
      );
      document.body.append(frame);
      return first;
    });
    expect(said).toEqual({ kodaFrame: 'ready' });
    expect(relay.unchanged()).toBe(true);
  } finally {
    at = 'the end';
    for (const end of cleanup) await end();
  }
});

test('L24 AC 29: each room of a relay has a key of its own on the phone', async ({ page }) => {
  const [homeA, homeB] = [await createHome(), await createHome()];
  let stop = async () => {};
  try {
    const cores = [await homeA.first(), await homeB.first()] as const;
    const rooms: string[] = [];
    for (const { client } of cores) {
      const { value } = await client.remote.configure({ reach: 'relay', relayUrl: relayUrl() });
      rooms.push(value.relay?.roomId ?? '');
    }
    const [a = '', b = ''] = rooms;
    ({ stop } = await relay.run(rooms, relay.port));
    for (const { client } of cores) await client.remote.enable({});
    // Every name that the page asks the browser for.
    await page.addInitScript(() => {
      const { open } = IDBFactory.prototype;
      const opened: string[] = [];
      Object.assign(window, { opened });
      IDBFactory.prototype.open = function (name, version) {
        opened.push(name);
        return open.call(this, name, version);
      };
    });
    await pair(page, cores[1].client);
    await pair(page, cores[0].client);
    const names = [`koda:${a}:phone`, `koda:${b}:phone`];
    expect(Object.keys(await keptBy(page)).sort()).toEqual([...names].sort());
    await page.goto(`${relayUrl()}/r/${a}/`);
    await ready(page);
    const opened = await page.evaluate(() => (window as unknown as { opened: string[] }).opened);
    expect(new Set(opened)).toEqual(new Set([names[0]]));
    const connected = async (at: 0 | 1) => (await cores[at].client.remote.status({})).connections;
    await expect.poll(() => connected(0)).toBe(1);
    await expect.poll(() => connected(1)).toBe(0);
    // Without its own key the other room is a stranger to this page.
    await page.evaluate((name) => void indexedDB.deleteDatabase(name), names[0] ?? '');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Pair this phone' })).toBeVisible();
  } finally {
    await stop();
    await homeA.close();
    await homeB.close();
  }
});
