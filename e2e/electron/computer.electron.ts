import { spawn } from 'node:child_process';
import { expect, type ElectronApplication } from '@playwright/test';
import type { KodaClient } from '@koda/contracts/rpc';
import { defaultRoutes, type FakeRoute } from '../../test/fake-provider-http';
import { computerRig, SESSION } from './computer-rig';
import { test, type DesktopScenario } from './desktop';
import { coreRuns, mainWindow, rpc, supervisor } from './launch';
import { createNativeChat, navigateToChat } from './native-chat';
import { xPerson, type XPerson } from './x-person';

/**
 * The desktop half of computer use in the built app (L23 §5.7): the real driver process with
 * `robotjs`, the real shortcut and the real windows, on the X server of the test. The Core sends
 * nothing here, so a test can stop it with SIGSTOP and take its place at the bridge.
 */
test.skip(process.platform !== 'linux', 'reads the pointer from an X server');

const HOTKEY = { id: 'stop-computer-use', accelerator: 'Control+Alt+Shift+S' };
type Approvals = Awaited<ReturnType<KodaClient['approvals']['list']>>;
const CHUNK = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fake' };
let person: XPerson;
test.beforeEach(async () => {
  person = await xPerson();
});
test.afterEach(() => person.close());

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function started(desktop: DesktopScenario): Promise<ElectronApplication> {
  const app = await desktop.launch();
  await mainWindow(app);
  await expect.poll(async () => (await supervisor(app)).state, { timeout: 30_000 }).toBe('running');
  // Koda in a corner, so that the agent has a place for its clicks.
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      window.setBounds({ x: 640, y: 300, width: 600, height: 480 });
  });
  return app;
}

/** Where the pointer goes back and forth while the agent works. */
const path = Array.from({ length: 400 }, (_, i) => ({
  op: 'move' as const,
  to: { x: 100 + (i % 100) * 3, y: 200 + (i % 7) },
}));

for (const hangs of [false, true]) {
  test(`L23 AC 5: the hotkey stops a driver that ${hangs ? 'hangs' : 'works'} while the Core is blocked`, async ({
    desktop,
  }) => {
    const app = await started(desktop);
    const rig = await computerRig(app);
    const core = (await supervisor(app)).pid ?? -1;
    const browser = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });
    const browserPid = browser.pid ?? -1;
    try {
      expect(await rig.call('os.globalShortcut.register', HOTKEY)).toEqual({ value: { ok: true } });
      await rig.call('computer.browserProcess', {
        pid: browserPid,
        pgid: browserPid,
        running: true,
      });
      await rig.session();
      const driver = (await rig.driverPid()) ?? -1;
      expect(await rig.ask({ op: 'down', at: { x: 90, y: 190 }, button: 'left' })).toMatchObject({
        ok: true,
      });
      expect((await person.look()).left).toBe(true);
      await rig.flood(path);
      const from = (await person.look()).x;
      await expect.poll(async () => (await person.look()).x).not.toBe(from);

      process.kill(core, 'SIGSTOP');
      // The pointer still moves without the Core, so a stop has something to end.
      const later = (await person.look()).x;
      await expect.poll(async () => (await person.look()).x).not.toBe(later);
      if (hangs) process.kill(driver, 'SIGSTOP');
      let before = await person.look();
      const pressed = performance.now();
      await person.chord('s');
      let last = pressed;
      let released = 0;
      while (performance.now() - pressed < 900) {
        const now = await person.look();
        if (now.x !== before.x || now.y !== before.y) last = performance.now();
        if (before.left && !now.left) released = performance.now();
        before = now;
      }
      const facts = { last: Math.round(last - pressed), released: Math.round(released - pressed) };
      test.info().annotations.push({ type: 'stop', description: JSON.stringify(facts) });
      process.stdout.write(`[stop] ${JSON.stringify(facts)}
`);
      expect(facts.last).toBeLessThanOrEqual(200);
      expect(facts.released).toBeGreaterThan(0);
      expect(before.left).toBe(false);
      expect(alive(driver)).toBe(false);
      await expect.poll(rig.driverPid).toBeUndefined();
      expect((await rig.windows()).every((window) => window.app)).toBe(true);
      // The Core had a second. After it main ends the browser itself.
      await expect.poll(() => browser.signalCode, { timeout: 3_000 }).toBe('SIGKILL');
      expect(performance.now() - pressed).toBeLessThan(2_500);
      expect(await rig.call('computer.startDriver', {})).toEqual({ code: 'computer.ended' });
    } finally {
      process.kill(core, 'SIGCONT');
      if (alive(browserPid)) browser.kill('SIGKILL');
    }
    await coreRuns(app);
    expect((await supervisor(app)).pid).toBe(core);
    await app.close();
  });
}

test('L23 AC 39, L01 AC 35: a Core that dies leaves no key down, no sign and no driver', async ({
  desktop,
}) => {
  const app = await started(desktop);
  const rig = await computerRig(app);
  await rig.session();
  const driver = (await rig.driverPid()) ?? -1;
  await rig.ask({ op: 'down', at: { x: 90, y: 190 }, button: 'left' });
  expect((await person.look()).left).toBe(true);
  const { pid, coreEpoch } = await supervisor(app);
  process.kill(pid ?? -1, 'SIGKILL');
  await expect.poll(() => alive(driver)).toBe(false);
  await expect.poll(async () => (await person.look()).left).toBe(false);
  await expect
    .poll(async () => (await supervisor(app)).coreEpoch, { timeout: 30_000 })
    .toBe(coreEpoch + 1);
  await expect.poll(rig.driverPid).toBeUndefined();
  expect((await rig.windows()).every((window) => window.app)).toBe(true);
  await app.close();
});

test('L23 AC 17: the driver refuses the windows of Koda and their keys', async ({ desktop }) => {
  const app = await started(desktop);
  const rig = await computerRig(app);
  await rig.session();
  const own = await rig.windows();
  expect(own.filter((window) => !window.app)).toMatchObject([{ visible: true, sandboxed: true }]);
  const before = await person.look();
  for (const { bounds } of own) {
    const at = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    expect(await rig.ask({ op: 'click', at, button: 'left', count: 1 })).toMatchObject({
      ok: false,
      code: 'computer.self_target',
    });
  }
  expect(await person.look()).toEqual(before);
  const focus = (on: boolean) =>
    app.evaluate(({ BrowserWindow }, focused) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.webContents.getURL().startsWith('app://')) continue;
        if (focused) window.focus();
        else window.blur();
      }
    }, on);
  await focus(true);
  await expect.poll(async () => (await rig.windows()).some((window) => window.focused)).toBe(true);
  expect(await rig.ask({ op: 'type', text: 'canary', delayMs: 0 })).toMatchObject({
    ok: false,
    code: 'computer.self_target',
  });
  const at = { x: 90, y: 190 };
  expect(await rig.ask({ op: 'move', to: at })).toMatchObject({ ok: true });
  expect(await person.look()).toMatchObject(at);
  await rig.call('computer.indicator.hide', { sessionId: SESSION });
  // Electron counts its processes a little later.
  await expect.poll(rig.driverPid).toBeUndefined();
  await app.close();
});

test('L23 AC 36: main knows a click of the driver from one of the person', async ({ desktop }) => {
  const app = await started(desktop);
  const rig = await computerRig(app);
  await rig.session();
  const at = { x: 90, y: 190 };
  const injected = async (time: number) => rig.call('computer.wasInjected', { at: time });
  expect(await rig.ask({ op: 'click', at, button: 'left', count: 1 })).toMatchObject({ ok: true });
  const agent = Date.now();
  expect(await injected(agent)).toEqual({ value: { injected: true } });
  await expect.poll(() => injected(Date.now())).toEqual({ value: { injected: false } });
  await person.click(at.x, at.y);
  expect(await injected(Date.now())).toEqual({ value: { injected: false } });
  // The driver that knew it is gone, and the click stays one of the agent.
  await rig.call('computer.indicator.hide', { sessionId: SESSION });
  expect(await injected(agent)).toEqual({ value: { injected: true } });
  await app.close();
});

test('L23 AC 25: the self-test sees the screen and the pointer, and leaves nothing behind', async ({
  desktop,
}) => {
  const app = await started(desktop);
  const rig = await computerRig(app);
  // Nothing but the bare root window: one colour, as a black wallpaper.
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.hide();
  });
  const before = await person.look();
  expect(await rig.call('computer.selfTest', { kind: 'capture' })).toEqual({ value: { ok: true } });
  expect(await rig.call('computer.selfTest', { kind: 'input' })).toEqual({ value: { ok: true } });
  expect(await person.look()).toEqual(before);
  await expect.poll(rig.driverPid).toBeUndefined();
  expect(await rig.windows()).toHaveLength(1);
  await app.close();
});

/**
 * The first half of L27 B29. Run with KODA_COMPUTER_BENCH=local on a screen of 2560×1600, as
 * `xvfb-run -s '-screen 0 2560x1600x24'` gives. The pictures are made in `frames/workload.test.ts`.
 */
test('L23 §8: main takes a picture of the screen', async ({ desktop }) => {
  test.skip(process.env['KODA_COMPUTER_BENCH'] !== 'local', 'a measurement');
  const app = await started(desktop);
  const rig = await computerRig(app);
  const displayId = await rig.session();
  const { size } = await app.evaluate(({ screen }) => screen.getPrimaryDisplay());
  const picture = { displayId, size: { widthPx: size.width, heightPx: size.height } };
  const took = await rig.timed('computer.capture', picture, 40);
  process.stdout.write(`[capture] ${JSON.stringify({ size, ...took })}\n`);
  expect(took.failed).toBe(0);
  await app.close();
});

test('L01 AC 27, L23 AC 23: a person answers in the panel and the keys stay where they were', async ({
  desktop,
}) => {
  test.setTimeout(120_000);
  const delta = (choice: object) => `data: ${JSON.stringify({ ...CHUNK, choices: [choice] })}\n\n`;
  const call = { name: 'write_file', arguments: '{"path":"notes.md","content":"hello"}' };
  let asked = false;
  const scripted: FakeRoute = ({ method, path: at, body }) => {
    if (asked || method !== 'POST' || !at.endsWith('/chat/completions')) return undefined;
    if (!body.includes('"tools"')) return undefined;
    asked = true;
    const tool_calls = [{ index: 0, id: 'call_1', type: 'function', function: call }];
    return {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      chunks: [
        delta({ index: 0, delta: { role: 'assistant', tool_calls }, finish_reason: null }),
        delta({ index: 0, delta: {}, finish_reason: 'tool_calls' }),
        'data: [DONE]\n\n',
      ],
    };
  };
  const provider = await desktop.provider([scripted, ...defaultRoutes]);
  const app = await desktop.launch({ provider });
  const page = await mainWindow(app);
  const { conversationId } = await createNativeChat(app, desktop, provider);
  await (await navigateToChat(page, conversationId)).fill('please write notes');
  await page.keyboard.press('Enter');
  const pending = async () =>
    (await rpc<Approvals>(app, 'approvals.list', { state: 'pending' })).items[0]?.id;
  await expect.poll(pending, { timeout: 30_000 }).toBeTruthy();
  const approvalId = (await pending()) as `apr_${string}`;

  const rig = await computerRig(app);
  const displayId = await rig.session();
  await rig.ask({ op: 'move', to: { x: 10, y: 10 } });
  const focus = await person.focus();
  const focused = async () => (await rig.windows()).map((window) => window.app && window.focused);
  const before = await focused();
  const shown = { sessionId: SESSION, displayId, approvalIds: [approvalId] };
  expect(await rig.call('computer.approvalPanel.show', shown)).toEqual({ value: { ok: true } });
  const visible = async () => (await rig.windows()).filter((w) => !w.app && w.visible);
  await expect.poll(async () => (await visible()).length).toBe(2);
  const bounds = (await visible()).find((w) => w.bounds.height > 40)?.bounds;
  if (!bounds) throw new Error('no panel');
  const texts = await Promise.all(
    app.windows().map(async (each) => ({ each, text: await each.locator('body').innerText() })),
  );
  const panel = texts.find(({ each, text }) => each !== page && text.includes('write_file'))?.each;
  if (!panel) throw new Error('the panel does not name the tool');
  if (process.env['KODA_PANEL_PICTURE'])
    await panel.screenshot({ path: process.env['KODA_PANEL_PICTURE'] });
  const fits = await panel.evaluate(() => {
    const { scrollHeight, clientHeight } = document.documentElement;
    return scrollHeight <= clientHeight;
  });
  expect(fits).toBe(true);
  const allow = await panel.locator('[data-answer=allow-once]').boundingBox();
  if (!allow) throw new Error('no button');
  const at = { x: bounds.x + allow.x + allow.width / 2, y: bounds.y + allow.y + allow.height / 2 };

  // The agent cannot answer it.
  expect(await rig.ask({ op: 'click', at, button: 'left', count: 1 })).toMatchObject({
    ok: false,
    code: 'computer.self_target',
  });
  expect(await pending()).toBe(approvalId);

  await person.click(at.x, at.y);
  await expect
    .poll(async () => await rpc<object>(app, 'approvals.get', { approvalId }))
    .toMatchObject({ state: 'answered', answer: 'allow-once', answeredBy: 'local-desktop' });
  expect(await person.focus()).toBe(focus);
  expect((await focused()).filter(Boolean)).toEqual(before.filter(Boolean));
  await rig.call('computer.approvalPanel.update', { approvalIds: [] });
  await expect.poll(async () => (await visible()).length).toBe(1);
  await rig.call('computer.indicator.hide', { sessionId: SESSION });
  await expect.poll(async () => (await rig.windows()).length).toBe(1);
  await expect(page.getByRole('main').getByText('ok', { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await app.close();
});
