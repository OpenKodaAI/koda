import { afterEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { localSites } from '../../../../test/fixtures/local-sites';
import { migratedTestDb } from '../../db/testing';
import { buildChildEnv } from '../../secrets';
import { actor, chromiumWorld, installedChromium, profile, PUBLIC } from './chromium-fixture';

/**
 * A page and the clipboard of the person (L23 §5.9). With a window it is the one of the system. Run
 * that case with `xvfb-run -a`.
 */
const executable = installedChromium();
const display = process.env['DISPLAY'];

const TRY = `(async () => {
  const kind = (error) => error.name;
  const state = async (name) => (await navigator.permissions.query({ name })).state;
  return {
    secure: isSecureContext,
    active: navigator.userActivation.isActive,
    read: await navigator.clipboard.readText().catch(kind),
    write: await navigator.clipboard.writeText('from the page').then(() => 'written', kind),
    states: [await state('clipboard-read'), await state('clipboard-write')],
    other: await state('geolocation'),
    paste: document.execCommand('paste'),
  };
})()`;

describe.skipIf(executable === null)('the clipboard', { timeout: 90_000 }, () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  async function start(headless: boolean) {
    const shown = headless ? {} : { DISPLAY: display ?? '' };
    const world = chromiumWorld(migratedTestDb(), executable ?? '', {
      settings: () => ({ enabled: true, headless, idleMinutes: 10 }),
      env: () => ({
        ...buildChildEnv({ consumer: 'browser-driver', source: process.env, platform: 'linux' }),
        ...shown,
        ...(headless ? {} : { XAUTHORITY: process.env['XAUTHORITY'] ?? '' }),
      }),
    });
    const local = await localSites();
    world.publicPort.value = local.port;
    // Only a page with a safe address has a clipboard, and this name counts as one.
    world.names['shop.localhost'] = Array.from({ length: 50 }, () => PUBLIC);
    local.sites['shop.localhost/'] = '<button>Go</button><input id=a>';
    close = async () => {
      await world.close();
      local.close();
    };
    const { runId } = actor(1);
    const signal = new AbortController().signal;
    await world.engine.acquire({ actor: actor(1), profileId: profile(1), signal });
    const open = async () => {
      const { id } = await world.engine.pages.open(runId);
      await world.engine.pages.navigate(runId, id, 'http://shop.localhost/', {
        timeoutMs: 30_000,
        signal,
      });
      return {
        id,
        work: <T>(work: (page: Page) => Promise<T>) => world.engine.pages.during(runId, id, work),
      };
    };
    return { open, drop: (id: string) => world.engine.pages.close(runId, id) };
  }

  async function neither(headless: boolean) {
    const { open, drop } = await start(headless);
    const first = await open();
    const ask = (page: Page) => page.click('button').then(() => page.evaluate(TRY));
    const refused = {
      secure: true,
      active: true,
      read: 'NotAllowedError',
      write: 'NotAllowedError',
      states: ['denied', 'denied'],
      other: 'prompt',
      paste: false,
    };
    expect(await first.work(ask)).toEqual(refused);
    // The answer belongs to the browser and not to the tab that was first.
    const second = await open();
    await drop(first.id);
    expect(await second.work(ask)).toEqual(refused);
  }

  it('no page reads or writes it by itself, not even after a click', () => neither(true));

  it.skipIf(!display)('the same with a window, where it is the one of the person', () =>
    neither(false),
  );
});
