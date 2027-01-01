import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { addDesk, AT_THE_SCREEN, deskLog } from '../../../../test/fixtures/fake-desk';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { tempDir } from '../../kernel/testing';
import { questionsOf } from './m10-computer-fixture';
import { calls, homeOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** The screen of a host with a Core of its own (L23 §5.11), in two composed Cores. */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

/** A host whose user is at the screen, and a desktop that has the program for it. */
async function withScreen(resources = addDesk): Promise<Pair> {
  const { path, cleanup } = tempDir('koda-who-');
  onTestFinished(cleanup);
  mkdirSync(join(path, 'bin'));
  writeFileSync(join(path, 'bin/who'), AT_THE_SCREEN, { mode: 0o755 });
  const PATH = `${join(path, 'bin')}:${process.env['PATH'] ?? '/usr/bin:/bin'}`;
  const h = await pair({
    resources,
    full: true,
    server: { env: { PATH } },
    host: { ports: { environments: () => [{ DISPLAY: ':7', XAUTHORITY: '/home/ada/.X' }] } },
  });
  await h.t.client.settings.set({ key: 'computer.desktop.enabled', value: true });
  return h;
}
const SLOWLY = { ...said('Slowly'), delayMs: 24 * 3_600_000 };
const look: [string, object] = ['computer', { action: 'screenshot' }];
const click: [string, object] = ['computer', { action: 'click', coordinate: [100, 50] }];
const names = (request: unknown) =>
  [...JSON.stringify(request).matchAll(/"name":"([a-z_]+)"/g)].map(([, name]) => name);
/** A run from its start to its end. */
async function finished(h: Pair): Promise<void> {
  const { runId } = await h.send(await h.talk(), 'Hello');
  await h.until(() => h.run(runId)?.status).toBe('completed');
}
/** Without the questions about its state, which come with every action. */
const ops = (h: Pair) => deskLog(h.p.home).map(({ op }) => op);

describe.skipIf(process.platform !== 'linux')('the screen of a host with a Core', () => {
  it('L23 AC 28: a session there needs a yes here, and the kill switch here ends it', async () => {
    const h = await withScreen();
    const { client } = h.t;
    const { pending, answer } = questionsOf(h);
    const home = homeOf(h);
    await h.load([calls(look), calls(click), SLOWLY]);
    const { runId } = await home.starts();
    await h.until(() => pending()).toHaveLength(1);
    expect(pending()[0]).toMatchObject({ tool_name: 'computer' });
    expect(JSON.parse(pending()[0]!.options)).toEqual(['allow-once', 'deny']);
    // Its person sees the sign before anybody touches something, and nothing else began.
    expect(ops(h)).toEqual(['started', 'displays', 'show']);
    expect(deskLog(h.p.home)[0]).toMatchObject({
      args: ['stdio', ':7', '/home/ada/.X'],
      others: [],
    });
    await answer(true);
    await h.until(() => pending()).toHaveLength(0);
    const done = () => home.results(runId).filter(({ status }) => status === 'done');
    // What a screen showed can come from anybody, so the click has a question of its own.
    await h.until(() => pending()).toHaveLength(1);
    await answer(true);
    await h.until(done).toHaveLength(2);
    expect(deskLog(h.p.home)).toContainEqual({
      ...{ op: 'click', at: { x: 100, y: 50 }, button: 'left', count: 1 },
    });
    const live = async () => (await client.computer.status({})).live;
    expect(await live()).toMatchObject([
      { hostId: h.p.id, kind: 'desktop', state: 'active', runId },
    ]);
    expect(ops(h)).not.toContain('releaseAll');

    await client.guardrails.engageKillSwitch({});
    await h.until(() => ops(h)).toContain('ended');
    expect(ops(h)).toContain('releaseAll');
    await expect.poll(live).toEqual([]);
    // The run ends too. Which of the two orders came first is no matter.
    const state = h.host.prepare('select state from computer_sessions').pluck();
    expect(state.all()).toEqual(['ended']);
  });

  it('L23 §5.11: the Stop on the sign of the host ends the session, and the next one asks again', async () => {
    const h = await withScreen();
    const { pending, answer } = questionsOf(h);
    const home = homeOf(h);
    await h.load([calls(look), SLOWLY]);
    const { runId } = await home.starts();
    await h.until(() => pending()).toHaveLength(1);
    await answer(true);
    await h.until(() => home.results(runId)[0]?.status).toBe('done');
    writeFileSync(join(h.p.home, 'desk.stop'), '');
    await h.until(() => ops(h)).toContain('ended');
    expect(ops(h)).toContain('stopped');
    await expect.poll(async () => (await h.t.client.computer.status({})).live).toEqual([]);
    // The desktop has the same end in its copy of the log.
    await h
      .until(() => h.t.db.prepare('select state, end_reason, host_id from computer_sessions').all())
      .toEqual([{ state: 'ended', end_reason: 'stopped_by_user', host_id: h.p.id }]);
  });

  it('L23 §5.11: a "no" starts nothing', async () => {
    const h = await withScreen();
    const { pending, answer } = questionsOf(h);
    const home = homeOf(h);
    await h.load([calls(look), said('Done')]);
    const { runId } = await home.starts();
    await h.until(() => pending()).toHaveLength(1);
    await answer(false);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    expect(home.results(runId)[0]?.status).not.toBe('done');
    await h.until(() => ops(h)).toContain('ended');
    expect(ops(h)).not.toContain('open');
    expect(ops(h)).not.toContain('capture');
  });

  it('L23 §5.11, R5107: a run has the tools and the limits that the settings of the desktop say', async () => {
    const h = await withScreen();
    const { settings } = h.t.client;
    const there = () =>
      h.host.prepare("select key, value from settings where key like 'computer.%'").all();
    await settings.set({ key: 'computer.desktop.maxActions', value: 55 });
    await settings.set({ key: 'computer.browser.headless', value: true });
    await h.load([said('One')]);
    await finished(h);
    expect(names((await h.calls())[0])).toEqual(
      expect.arrayContaining(['computer', 'browser_open']),
    );
    expect(there()).toEqual(
      expect.arrayContaining([
        { key: 'computer.desktop.maxActions', value: '55' },
        { key: 'computer.browser.headless', value: 'true' },
      ]),
    );

    await settings.set({ key: 'computer.desktop.enabled', value: false });
    await settings.set({ key: 'computer.browser.enabled', value: false });
    await settings.reset({ keys: ['computer.desktop.maxActions'] });
    await h.load([said('Two')]);
    await finished(h);
    const offered = names((await h.calls()).at(-1));
    expect(offered).not.toContain('computer');
    expect(offered.filter((name) => name?.startsWith('browser_'))).toEqual([]);
    expect(there()).not.toContainEqual({ key: 'computer.desktop.maxActions', value: '55' });
  });

  it('L23 §5.11, R4476: without a program for its system a host has no tool for its screen', async () => {
    const h = await withScreen(() => undefined);
    await h.load([said('Done')]);
    await finished(h);
    const offered = names((await h.calls())[0]);
    expect(offered).toContain('browser_open');
    expect(offered).not.toContain('computer');
  });

  it('L24b §4.6: a link that breaks while the program is on its way costs a run no tool', async () => {
    const h = await withScreen();
    await h.load([said('Done')]);
    const conversationId = await h.talk();
    const { link } = h.p.server;
    link.delay(30);
    const { runId } = await h.send(conversationId, 'Hello');
    const bin = join(h.p.home, '.koda/bin');
    const arriving = () =>
      existsSync(bin) &&
      readdirSync(bin, { recursive: true, encoding: 'utf8' }).some((name) =>
        name.includes('koda-desk.tmp-'),
      );
    await expect.poll(arriving, { interval: 5, timeout: 15_000 }).toBe(true);
    link.cut({ refuse: true });
    link.delay(0);
    await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
    // Nothing of it was sent, so what it brings is put together with the next link.
    expect(h.hostRun(runId)).toMatchObject({ state: 'outbox', bundle_sha256: null });
    await h.back();
    await h.until(() => h.run(runId)?.status).toBe('completed');
    expect(names((await h.calls())[0])).toContain('computer');
  });
});
