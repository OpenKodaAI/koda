import { afterEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { actor, chromiumWorld, installedChromium, profile } from '../browser/chromium-fixture';
import type { RawFrame } from '../ports';
import { sessionBrowser, type MaskOf } from './browser';

const executable = installedChromium();
const { signal } = new AbortController();
const RUN = actor(1).runId;

const bytes = (frame: RawFrame | null) => {
  if (frame?.format !== 'encoded') throw new Error('no picture');
  return Buffer.from(frame.data);
};

describe.skipIf(executable === null)(
  'the picture of a page with a real Chromium (L23 §5.3)',
  { timeout: 60_000 },
  () => {
    let world: ReturnType<typeof chromiumWorld>;
    afterEach(() => world.close());

    async function open(maskOf?: MaskOf) {
      world = chromiumWorld(migratedTestDb(), executable ?? '');
      const { engine } = world;
      const browser = sessionBrowser(
        { engine, profiles: { forAgent: async () => ({ id: profile(1), dir: '' }) } },
        maskOf,
      );
      const lease = await browser.acquire(actor(1), signal);
      const page = await engine.pages.open(RUN);
      await engine.pages.during(RUN, page.id, (p) =>
        p.setContent('<input id=secret value=hunter2 style="background:white">'),
      );
      return { engine, browser, lease, page };
    }

    it('is the PNG of the viewport, and null once the run has no page', async () => {
      const { engine, browser, page, lease } = await open();
      const png = bytes(await browser.capture(RUN, signal));
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      const view = await engine.pages.during(RUN, page.id, async (p) => p.viewportSize());
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([view?.width, view?.height]);
      expect(lease.profileId).toBe(profile(1));
      await browser.close(RUN);
      expect(await browser.capture(RUN, signal)).toBeNull();
    });

    it('covers a field with a secret', async () => {
      const masks: string[] = [];
      let on = false;
      const { browser } = await open((runId, p) => {
        masks.push(runId);
        return Promise.resolve(on ? [p.locator('#secret')] : []);
      });
      const plain = bytes(await browser.capture(RUN, signal));
      on = true;
      const covered = bytes(await browser.capture(RUN, signal));
      expect(covered.equals(plain)).toBe(false);
      on = false;
      expect(bytes(await browser.capture(RUN, signal)).equals(plain)).toBe(true);
      expect(masks).toEqual([RUN, RUN, RUN]);
    });
  },
);
