import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { blockingViolations } from '../axe';
import { expect, test } from './fixtures';
import { textReply, toolCall } from './model';
import { authenticator, goTo, keptBy, pair, ready, say, sidebarButton } from './phone';

/** The app of the phone, as it is built, at an address of its own (L24 §5.2 `tunnel`). */

test('L24 AC 24: pairs, keeps its key wrapped, and comes back with it after a reload', async ({
  page,
  direct: { first, front },
}) => {
  const device = await pair(page, first.client);
  const name = `koda:${front.origin}:phone`;
  const kept = await keptBy(page);
  expect(Object.keys(kept)).toEqual([name]);
  // A key that no script can read closes the one of the device.
  const row = await page.evaluate(async (database) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const opening = indexedDB.open(database);
      opening.onsuccess = () => resolve(opening.result);
    });
    const value = await new Promise<Record<string, unknown>>((resolve) => {
      const reading = db.transaction('kept').objectStore('kept').get('device');
      reading.onsuccess = () => resolve(reading.result as Record<string, unknown>);
    });
    db.close();
    const wrapKey = value['wrapKey'] as CryptoKey;
    const raw = await crypto.subtle.exportKey('raw', wrapKey).then(
      () => 'readable',
      () => 'closed',
    );
    return { names: Object.keys(value), raw, extractable: wrapKey.extractable };
  }, name);
  expect(row).toMatchObject({ raw: 'closed', extractable: false });
  expect(row.names).not.toContain('key');
  expect(row.names).toContain('wrapped');

  await page.reload();
  await ready(page);
  const [again] = await first.client.remote.devices.list({});
  expect(again).toMatchObject({ id: device.id, state: 'active' });
  await sidebarButton(page).click();
  await expect(page.getByText('Rune').filter({ visible: true }).first()).toBeVisible();
});

test('L28 AC 16: the app pairs with a headless Core and answers an approval', async ({
  page,
  direct: { first, home },
}) => {
  await pair(page, first.client);
  home.replies.push(
    toolCall('write_file', { path: 'note.md', content: '# Note\n' }),
    textReply(['The note ', 'is ', 'written.']),
  );
  await say(page, first.conversationId, 'Write the note');
  await page.getByRole('button', { name: 'Allow once' }).first().click();
  // The answer waits a few seconds, in which the person can take it back.
  await expect(page.getByRole('main').getByText('The note is written.')).toBeVisible({
    timeout: 20_000,
  });
  const [approval] = (await first.client.approvals.list({ kind: 'tool', state: 'answered' })).items;
  expect(approval).toMatchObject({ state: 'answered', answer: 'allow-once' });
  expect(approval?.answeredBy).toMatch(/^device:dev_/);
});

test('L30 AC 30: a phone that rested asks for the person, and goes on without a reload', async ({
  context,
  page,
  direct: { first },
}) => {
  await authenticator(context, page);
  const { id } = await pair(page, first.client, {
    async meanwhile() {
      await page.getByRole('button', { name: 'Set up biometric confirmation' }).click();
      await expect(page.getByText('Biometric confirmation is set up')).toBeVisible();
    },
  });
  await page.evaluate(() => void Object.assign(window, { samePage: true }));
  await say(page, first.conversationId, 'Hello');
  await expect(page.getByRole('main').getByText('Hello')).toBeVisible();
  // Nobody confirmed in these 15 minutes, which is what the computer sees from here on.
  await first.client.remote.devices.update({ id, confirmOnDevice: true });
  await say(page, first.conversationId, 'Hello again');
  const lock = page.getByRole('dialog', { name: 'Koda is locked' });
  await expect(lock).toBeVisible();
  await lock.getByRole('button', { name: 'Unlock' }).click();
  await expect(lock).toHaveCount(0);
  await say(page, first.conversationId, 'Hello again');
  await expect(page.getByRole('main').getByText('Hello again').first()).toBeVisible();
  await expect
    .poll(async () => {
      const { items } = await first.client.messages.list({ conversationId: first.conversationId });
      return JSON.stringify(items);
    })
    .toContain('Hello again');
  expect(await page.evaluate(() => 'samePage' in window)).toBe(true);
});

test('R5427: a phone that signs out is gone from the computer, and says it when the computer did not hear', async ({
  page,
  direct: { first, front },
}) => {
  const { devices } = first.client.remote;
  const signOut = async () => {
    await sidebarButton(page).click();
    await page.getByRole('button', { name: /^Account/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.evaluate(() => Object.assign(window, { before: true }));
    await page
      .getByRole('dialog', { name: 'Sign out of this phone?' })
      .getByRole('button', { name: 'Sign out' })
      .click();
    // The page loads again by itself. A reload of the test in the middle of that is refused.
    await page.waitForFunction(() => !('before' in window));
    await expect(page.getByRole('heading', { name: 'Pair this phone' })).toBeVisible();
  };
  const stateOf = async (id: string) =>
    (await devices.list({})).find((one) => one.id === id)?.state;
  const left = page.getByText('Your computer did not hear that you signed out');

  const { id } = await pair(page, first.client);
  await signOut();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Pair this phone' })).toBeVisible();
  await expect(left).toHaveCount(0);
  expect(await stateOf(id)).not.toBe('active');

  const second = await pair(page, first.client);
  // The computer is not there: nothing answers behind the tunnel, and the line is cut.
  front.leadTo(1);
  front.cut();
  await expect(page.getByText('Reconnecting to Koda').first()).toBeVisible({ timeout: 20_000 });
  await signOut();
  await expect(left).toBeVisible();
  expect(await blockingViolations(page)).toEqual([]);
  await page.reload();
  await expect(left).toBeVisible();
  expect(await keptBy(page)).toEqual({ [`koda:${front.origin}:phone`]: { listed: true } });
  expect(await stateOf(second.id)).toBe('active');
});

test('L24 AC 25: a picture comes in pieces and shows from an object URL, a page only in the opaque frame', async ({
  page,
  direct: { first, front },
}) => {
  await pair(page, first.client);
  // Noise does not compress, so it takes more than one piece of 256 KiB.
  const pixels = randomBytes(420 * 420 * 3);
  const png = await sharp(pixels, { raw: { width: 420, height: 420, channels: 3 } })
    .png()
    .toBuffer();
  expect(png.length).toBeGreaterThan(2 * 262_144);
  const { uploads, sessions, artifacts, agents } = first.client;
  const sha256 = createHash('sha256').update(png).digest('hex');
  const { uploadId } = (await uploads.begin({ name: 'noise.png', size: png.length, sha256 })).value;
  for (let offset = 0; offset < png.length; offset += 262_144) {
    const bytes = png.subarray(offset, offset + 262_144).toString('base64');
    await uploads.append({ uploadId, offset, bytes });
  }
  await uploads.commit({ uploadId, sha256 });
  const { conversationId } = first;
  await sessions.send({ conversationId, text: 'A picture', uploadIds: [uploadId], delivery: 'queue' }); // prettier-ignore
  await goTo(page, `/chat/${conversationId}`);
  const picture = page.locator('img[src^="blob:"]').first();
  await expect(picture).toBeVisible();
  await expect
    .poll(() => picture.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth))
    .toBeGreaterThan(0);

  const { storage } = await agents.get({ id: first.agent.id });
  const path = join(storage.outputDir, 'page.html');
  await writeFile(path, '<!doctype html><html><body><h1>Only here</h1></body></html>');
  const { id } = (await artifacts.track({ agentId: first.agent.id, path })).value;
  await goTo(page, `/agents/${first.agent.id}?section=artifacts&artifact=${id}`);
  const frame = page.locator('iframe');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(
    page.frameLocator('iframe').frameLocator('iframe').getByRole('heading', { name: 'Only here' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Only here' })).toHaveCount(0);
  // The app, the static page of the shell, and the document without an address.
  expect(page.frames().map((one) => one.url().split('#')[0])).toEqual([
    ...[`${front.origin}/`, `${front.origin}/frame.html`, 'about:srcdoc'],
  ]);
});

test('L24 §5.8: the browser reads the manifest, so the app goes on the home screen', async ({
  context,
  page,
  direct: { front },
}) => {
  const refused: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') refused.push(message.text());
  });
  await page.goto(`${front.origin}/`);
  await expect(page.getByRole('heading', { name: 'Pair this phone' })).toBeVisible();
  const cdp = await context.newCDPSession(page);
  const { data, errors } = await cdp.send('Page.getAppManifest');
  expect(refused).toEqual([]);
  expect(errors).toEqual([]);
  expect(JSON.parse(data ?? '{}')).toMatchObject({ name: 'Koda', display: 'standalone' });
});
