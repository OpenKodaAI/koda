import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CHROMIUM, hasPlacedChromium } from '../../../../test/fixtures/chromium';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { pinnedRevision } from '../../computer';
import { POLL, sessionCores } from './m9-session-fixture';

/** A browser session of the composed Core on a real Chromium, in the place of the installed one. */

const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

describe.skipIf(!hasPlacedChromium)('a browser session with a real browser', () => {
  it('L23 AC 26: the browser stays open while the person has the page, and ten minutes more', async () => {
    const t = await sessionCore({ screen: false });
    const engine = join(t.dataDir, 'ms-playwright', `chromium-${pinnedRevision()}`);
    mkdirSync(join(engine, 'chrome-linux64'), { recursive: true });
    writeFileSync(join(engine, 'INSTALLATION_COMPLETE'), pinnedRevision());
    // The container runs as root, where Chromium has no sandbox.
    writeFileSync(
      join(engine, 'chrome-linux64/chrome'),
      `#!/bin/sh\nexec '${CHROMIUM}' --no-sandbox "$@"\n`,
      { mode: 0o755 },
    );
    await t.client.settings.set({ key: 'computer.browser.headless', value: true });
    await t.client.settings.set({ key: 'computer.browser.contextIdleMinutes', value: 10 });
    const [actor] = await t.runs(1);
    if (!actor) throw new Error('no run');
    const signal = new AbortController().signal;
    const { sessions, queue } = t.computer;
    const { id } = await queue.run(actor.runId, 'browser', signal, () =>
      sessions.open({ actor, kind: 'browser', driver: 'playwright', signal }),
    );
    expect(t.status(actor.runId)?.status).toBe('running');
    const look = () =>
      t.drive(
        sessions.act(id, {
          class: 'observe',
          name: 'screenshot',
          params: {},
          run: async (step) => step.picture(),
        }),
      );
    // Without a page there is no picture. The tools of K4 open the first one.
    const picture = await look().catch((error: unknown) => error);
    expect(picture).toMatchObject({
      code: expect.stringMatching(/^(computer|browser)\./) as string,
    });

    const inUse = async () =>
      (await t.client.browser.profiles.list({})).some((profile) => profile.inUse);
    expect(await inUse()).toBe(true);
    const over = sessions.takeOver(id, { reasonKey: 'computer.takeover.sign_in', signal });
    over.catch(() => undefined);
    await vi.waitFor(() => expect(sessions.get(id)?.state).toBe('taken_over'), POLL);
    expect(t.status(actor.runId)?.status).toBe('waiting_input');
    for (let minute = 0; minute < 9; minute += 1) t.clock.advance(60_000);
    t.clock.advance(60_000 * 11 - 1);
    expect(await inUse()).toBe(true);
    await sessions.takeOverDone(id, 'local-desktop');
    await over;
    expect(sessions.get(id)?.state).toBe('active');
    expect(t.status(actor.runId)?.status).toBe('running');
    t.clock.advance(60_000 * 10 + 1_000);
    await vi.waitFor(async () => expect(await inUse()).toBe(false), POLL);
    // The session lives on, and its next action takes a browser again.
    expect(sessions.get(id)?.state).toBe('active');
  });
});
