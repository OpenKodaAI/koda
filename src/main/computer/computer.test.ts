import { describe, expect, it } from 'vitest';
import { APPROVAL, computerRig, DISPLAY, OTHER, SESSION, settle } from './testing';
import { PANEL_CHANNELS, SIGN_CHANNELS } from './surface';

const STOP = { id: 'stop-computer-use', accelerator: 'Ctrl+Alt+Shift+S' };

describe('the driver', () => {
  it('does not exist before a session has its sign, nor after the session', async () => {
    const t = computerRig();
    await expect(t.call['computer.startDriver']({})).rejects.toMatchObject({
      code: 'computer.ended',
    });
    expect(t.drivers).toEqual([]);
    const { driver } = await t.live();
    expect(driver?.posted.map(({ type }) => type)).toEqual(['computer.windows', 'attach']);
    expect(driver?.ports).toEqual(['driver-end']);
    expect(t.toCore).toEqual([
      { message: { type: 'computerDriver.port', driverEpoch: 1 }, port: 'core-end' },
    ]);
    // Asking again keeps it.
    expect(await t.call['computer.startDriver']({})).toEqual({ driverEpoch: 1 });
    await t.call['computer.indicator.hide']({ sessionId: SESSION });
    expect(t.log).toEqual([
      'sign shown',
      'driver 1 started',
      'sign closed',
      'driver 1 asked to release',
      'driver 1 killed',
    ]);
  });

  it('L23 §5.4: a session right after another one gets a driver of its own', async () => {
    const t = computerRig();
    const { driver } = await t.live();
    if (driver) driver.hangs = true;
    const ended = t.call['computer.indicator.hide']({ sessionId: SESSION });
    // The old driver still lets its keys go. It answers nothing any more.
    const tested = t.call['computer.selfTest']({ kind: 'input' });
    const next = t.live({ sessionId: OTHER });
    await settle();
    driver?.say({ type: 'released' });
    await ended;
    expect(await tested).toEqual({ ok: true });
    await next;
    expect(driver?.killed).toBe(true);
    expect(t.drivers.at(-1)?.killed).toBe(false);
    expect(t.toCore.filter(({ port }) => port)).toHaveLength(2);
  });

  it('a driver that hangs when its session ends is killed, and a fresh one lets go', async () => {
    const t = computerRig();
    const { driver } = await t.live();
    if (driver) driver.hangs = true;
    const hidden = t.call['computer.indicator.hide']({ sessionId: SESSION });
    await settle();
    expect(driver?.killed).toBe(false);
    t.clock.advance(500);
    await hidden;
    expect(driver?.killed).toBe(true);
    expect(t.drivers).toHaveLength(2);
    expect(t.drivers[1]?.posted.map(({ type }) => type)).toEqual([
      'computer.windows',
      'releaseAll',
    ]);
    expect(t.drivers[1]?.killed).toBe(true);
  });

  it('one that dies by itself gets its keys released', async () => {
    const t = computerRig();
    const { driver } = await t.live();
    driver?.exit();
    await settle();
    expect(t.drivers).toHaveLength(2);
    expect(t.drivers[1]?.killed).toBe(true);
    expect(await t.call['computer.startDriver']({})).toEqual({ driverEpoch: 3 });
  });

  it('gets every change of the windows, and ignores what is no message', async () => {
    const t = computerRig();
    const { driver } = await t.live();
    t.state.windows = { bounds: null, focused: true };
    t.computer.windowsChanged();
    expect(driver?.posted.at(-1)).toEqual({
      type: 'computer.windows',
      bounds: null,
      focused: true,
    });
    driver?.say({ type: 'released', text: 'canary' });
    driver?.say('canary');
    expect(t.lines).toHaveLength(2);
    expect(t.lines.join()).not.toContain('canary');
  });
});

describe('the stop', () => {
  it('L23 AC 5: kills the driver first, releases with a fresh one, then tells the Core', async () => {
    const t = computerRig();
    const { driver } = await t.live();
    if (driver) driver.hangs = true;
    t.log.length = 0;
    const stopped = t.computer.stop('hotkey');
    // Before anything could wait.
    expect(t.log).toEqual([
      'driver 1 killed',
      'driver 2 started',
      'driver 2 asked to release',
      'sign closed',
      'core told hotkey',
    ]);
    await stopped;
    expect(t.log.slice(5)).toEqual(['driver 2 killed']);
    expect(t.killed).toEqual([]);
  });

  it('L23 AC 5: ends the browsers when the Core rejects or does not answer', async () => {
    const t = computerRig();
    await t.live();
    const browser = { pid: 40, pgid: 40, userDataDir: '/tmp/p' };
    await t.call['computer.browserProcess']({ ...browser, running: true });
    await t.call['computer.browserProcess']({ ...browser, pid: 41, pgid: null, running: true });
    await t.call['computer.browserProcess']({ ...browser, pid: 42, running: true });
    await t.call['computer.browserProcess']({ ...browser, pid: 42, running: false });
    t.state.core = () => Promise.reject(new Error('timeout'));
    await t.computer.stop('hotkey');
    expect(t.killed).toEqual([
      [40, 40],
      [41, null],
    ]);
    await t.computer.stop('hotkey');
    expect(t.killed).toHaveLength(2);
  });

  it('L23 AC 5: a second press while the first runs changes nothing', async () => {
    const t = computerRig();
    await t.live();
    const first = t.computer.stop('hotkey');
    const before = [...t.log];
    const second = t.computer.stop('indicator');
    expect(t.log).toEqual(before);
    await Promise.all([first, second]);
    expect(t.told).toEqual(['hotkey']);
    expect(t.drivers).toHaveLength(2);
  });

  it('L23 AC 5: the button of the sign, the hotkey and the kill switch take the same way', async () => {
    for (const by of ['indicator', 'hotkey', 'kill-switch'] as const) {
      const t = computerRig();
      expect(await t.call['os.globalShortcut.register'](STOP)).toEqual({ ok: true });
      const kill = { id: 'kill-switch', accelerator: 'Ctrl+K' };
      await t.call['os.globalShortcut.register'](kill);
      const { driver, sign } = await t.live();
      if (by === 'indicator') sign?.say(SIGN_CHANNELS.stop);
      if (by === 'hotkey') t.registered.get(STOP.accelerator)?.();
      if (by === 'kill-switch') t.registered.get(kill.accelerator)?.();
      expect(driver?.killed).toBe(true);
      expect(sign?.closed).toBe(true);
      expect(t.told).toEqual([by]);
      await settle();
      expect(t.toCore.filter(({ message }) => message.type === 'shortcut.fired')).toEqual(
        by === 'kill-switch' ? [{ message: { type: 'shortcut.fired', id: 'kill-switch' } }] : [],
      );
    }
  });

  it('a stopped session cannot come back, another one can', async () => {
    const t = computerRig();
    await t.live();
    await t.computer.stop('hotkey');
    await expect(t.live()).rejects.toMatchObject({ code: 'computer.ended' });
    await t.live({ sessionId: OTHER });
    expect(t.surfaces.at(-1)?.shown).toBe(1);
  });

  it('a stop while the sign is being made leaves no sign', async () => {
    const t = computerRig();
    const live = t.live();
    await t.computer.stop('hotkey');
    await expect(live).rejects.toMatchObject({ code: 'computer.ended' });
    expect(t.surfaces.map(({ shown, closed }) => [shown, closed])).toEqual([[0, true]]);
    expect(t.drivers.every(({ killed }) => killed)).toBe(true);
  });

  it('a sign that goes away stops the session', async () => {
    const t = computerRig();
    const { driver, sign } = await t.live();
    sign?.crash();
    expect(driver?.killed).toBe(true);
    expect(t.told).toEqual(['indicator']);
  });

  it('without a session it starts nothing and still tells the Core', async () => {
    const t = computerRig();
    await t.computer.stop('hotkey');
    expect(t.log).toEqual(['core told hotkey']);
  });

  it('L23 AC 39: the exit of the Core with a live session ends the driver and its keys', async () => {
    const t = computerRig();
    await t.call['os.globalShortcut.register'](STOP);
    expect(t.computer.coreGone()).toBeUndefined();
    await t.call['os.globalShortcut.register'](STOP);
    const { driver, sign } = await t.live();
    const released = t.computer.coreGone();
    expect(driver?.killed).toBe(true);
    expect(sign?.closed).toBe(true);
    expect(t.registered.size).toBe(0);
    await released;
    expect(t.drivers).toHaveLength(2);
    expect(t.drivers.every(({ killed }) => killed)).toBe(true);
    expect(t.told).toEqual([]);
  });

  it('gives up on a release that nobody confirms, and says so', async () => {
    const t = computerRig();
    await t.live();
    t.state.driver = () => undefined;
    const stopped = t.computer.stop('hotkey');
    await settle();
    t.clock.advance(2_000);
    await settle();
    t.clock.advance(2_000);
    await stopped;
    expect(t.drivers).toHaveLength(3);
    expect(t.drivers.every(({ killed }) => killed)).toBe(true);
    expect(t.lines).toEqual(['the computer driver could not let the keys go']);
  });
});

describe('the shortcuts', () => {
  it('L23 AC 4: true only when the system gave the keys', async () => {
    const t = computerRig();
    const register = (accelerator: string, id = STOP.id) =>
      t.call['os.globalShortcut.register']({ accelerator, id });
    t.state.refuses.add('Ctrl+X');
    expect(await register('Ctrl+X')).toEqual({ ok: false });
    expect(await register('nonsense')).toEqual({ ok: false });
    expect(await register('Ctrl+A')).toEqual({ ok: true });
    // The new one first, so that there is always a way to stop.
    expect(await register('Ctrl+B')).toEqual({ ok: true });
    expect(t.log).toEqual(['+Ctrl+A', '+Ctrl+B', '-Ctrl+A']);
    // A refused change keeps the old one.
    expect(await register('Ctrl+X')).toEqual({ ok: false });
    expect([...t.registered.keys()]).toEqual(['Ctrl+B']);
    expect(await register('Ctrl+B', 'kill-switch')).toEqual({ ok: false });
    await t.call['os.globalShortcut.unregister']({ id: STOP.id, accelerator: 'Ctrl+A' });
    expect(t.registered.size).toBe(0);
  });
});

describe('clicks of the driver', () => {
  it('L23 AC 36: asks the driver, also while it works', async () => {
    const t = computerRig();
    await t.live();
    const at = t.clock.now();
    expect(await t.call['computer.wasInjected']({ at })).toEqual({ injected: false });
    t.state.driver = (fake, message) =>
      message.type === 'wasInjected' &&
      fake.say({ type: 'wasInjected', id: message.id, injected: message.at === at });
    expect(await t.call['computer.wasInjected']({ at })).toEqual({ injected: true });
  });

  it('L23 AC 36: a click in the life of a driver nobody can ask counts as injected', async () => {
    const t = computerRig();
    const before = t.clock.now();
    t.clock.advance(1_000);
    const { driver } = await t.live();
    if (driver) driver.hangs = true;
    const asked = t.call['computer.wasInjected']({ at: t.clock.now() });
    t.clock.advance(1_000);
    expect(await asked).toEqual({ injected: true });
    const during = t.clock.now();
    t.clock.advance(1_000);
    await t.computer.stop('hotkey');
    t.clock.advance(1_000);
    expect(await t.call['computer.wasInjected']({ at: during })).toEqual({ injected: true });
    expect(await t.call['computer.wasInjected']({ at: before })).toEqual({ injected: false });
    expect(await t.call['computer.wasInjected']({ at: t.clock.now() })).toEqual({
      injected: false,
    });
  });

  it.each([-600_000, 600_000])(
    'L23 AC 36: still asks the driver after the clock was set by %d ms',
    async (step) => {
      const t = computerRig();
      await t.live();
      t.clock.advance(5_000);
      const answers = t.state.driver;
      t.state.driver = (fake, message) =>
        message.type === 'wasInjected'
          ? fake.say({ type: 'wasInjected', id: message.id, injected: true })
          : answers(fake, message);
      const ask = (at: number) => t.call['computer.wasInjected']({ at });
      const before = t.clock.now();
      t.clock.setWall(t.clock.now() + step);
      const after = t.clock.now();
      expect(await ask(before)).toEqual({ injected: true });
      expect(await ask(after)).toEqual({ injected: true });
      // Nobody can ask it any more, so its life counts on both clocks.
      await t.computer.stop('hotkey');
      t.clock.advance(1_000);
      expect(await ask(before)).toEqual({ injected: true });
      expect(await ask(after)).toEqual({ injected: true });
      expect(await ask(t.clock.now())).toEqual({ injected: false });
    },
  );
});

describe('the sign and the panel', () => {
  it('L01 AC 27: the sign is there before the call resolves, and nothing takes the focus', async () => {
    const t = computerRig();
    await t.call['os.globalShortcut.register'](STOP);
    const { sign } = await t.live({ driver: false });
    expect(sign?.shown).toBe(1);
    expect(sign?.boxes[0]).toEqual({ x: 460, y: 0, width: 360, height: 40 });
    expect(sign?.sent[0]?.payload).toEqual({
      title: 'computer.desktop.controlling Nova',
      action: '',
      stop: 'computer.desktop.stop',
      hint: 'computer.desktop.stop_hint Ctrl+Alt+Shift+S',
    });
    // Clicks go through, except over the button.
    expect(sign?.passes).toBe(true);
    sign?.say(SIGN_CHANNELS.over, true);
    expect(sign?.passes).toBe(false);
    sign?.say(SIGN_CHANNELS.over, 'yes');
    sign?.say(SIGN_CHANNELS.over, false);
    expect(sign?.passes).toBe(true);
    await t.call['computer.indicator.update']({
      sessionId: SESSION,
      agentName: 'Nova',
      actionKey: 'some.key',
    });
    expect(sign?.sent.at(-1)?.payload).toMatchObject({ action: 'some.key' });
  });

  it('L01 AC 27: the panel appears with its content, moves nowhere, and goes with an empty list', async () => {
    const t = computerRig();
    await t.call['computer.approvalPanel.show']({
      sessionId: SESSION,
      displayId: '1',
      approvalIds: [APPROVAL],
    });
    expect(t.surfaces).toEqual([]);
    await t.live();
    await t.call['computer.approvalPanel.show']({
      sessionId: SESSION,
      displayId: '1',
      approvalIds: [APPROVAL],
    });
    const panel = t.surfaces.at(-1);
    expect(t.connected).toEqual([panel]);
    expect(panel?.sent).toEqual([
      { channel: PANEL_CHANNELS.approvals, payload: { ids: [APPROVAL], agentName: 'Nova' } },
    ]);
    expect(panel?.shown).toBe(0);
    panel?.say(PANEL_CHANNELS.height, 'tall');
    panel?.say(PANEL_CHANNELS.height, 0);
    expect(panel?.shown).toBe(0);
    panel?.say(PANEL_CHANNELS.height, 200);
    panel?.say(PANEL_CHANNELS.height, 220);
    expect(panel?.shown).toBe(1);
    // The pointer is at the top left, so the panel is at the bottom right.
    expect(panel?.boxes.at(-1)).toEqual({ x: 884, y: 564, width: 380, height: 220 });
    await t.call['computer.approvalPanel.hide']({ sessionId: OTHER });
    expect(panel?.closed).toBe(false);
    await t.call['computer.approvalPanel.update']({ approvalIds: [] });
    expect(panel?.closed).toBe(true);
  });

  it('L23 §5.7: the sign names the keys that stop now, also while nothing else changes', async () => {
    const t = computerRig();
    const register = (accelerator: string, id = STOP.id) =>
      t.call['os.globalShortcut.register']({ id, accelerator });
    const { sign } = await t.live({ driver: false });
    const hint = () => (sign?.sent.at(-1)?.payload as { hint: string }).hint;
    expect(hint()).toBe('');
    await register(STOP.accelerator);
    expect(hint()).toBe('computer.desktop.stop_hint Ctrl+Alt+Shift+S');
    await register('Ctrl+Alt+Shift+X');
    expect(hint()).toBe('computer.desktop.stop_hint Ctrl+Alt+Shift+X');
    // The system keeps this one, so the old one still stops.
    t.state.refuses.add('Ctrl+Alt+Shift+Y');
    await register('Ctrl+Alt+Shift+Y');
    expect(hint()).toBe('computer.desktop.stop_hint Ctrl+Alt+Shift+X');
    const said = sign?.sent.length;
    await register('Ctrl+Alt+Shift+K', 'kill-switch');
    expect(sign?.sent).toHaveLength(said ?? 0);
    await t.call['os.globalShortcut.unregister']({ id: STOP.id, accelerator: 'Ctrl+Alt+Shift+X' });
    expect(hint()).toBe('');
  });

  it('L23 §5.7: the panel goes with the session to another screen, and not without a reason', async () => {
    const t = computerRig();
    t.state.displays = [DISPLAY, { ...DISPLAY, id: '2', primary: false }];
    t.state.boxes.set('2', { x: 1280, y: 0, width: 1920, height: 1080 });
    await t.live();
    const question = { sessionId: SESSION, approvalIds: [APPROVAL] };
    await t.call['computer.approvalPanel.show']({ ...question, displayId: '1' });
    const panel = t.surfaces.at(-1);
    panel?.say(PANEL_CHANNELS.height, 220);
    const placed = panel?.boxes.length ?? 0;
    // No button moves under a hand while the screen is the same.
    t.computer.displaysChanged();
    await t.call['computer.approvalPanel.show']({ ...question, displayId: '1' });
    expect(panel?.boxes).toHaveLength(placed);

    await t.live({ displayId: '2' });
    expect(panel?.boxes.at(-1)).toEqual({ x: 2804, y: 844, width: 380, height: 220 });
    // The same screen has another size now.
    t.state.boxes.set('2', { x: 1280, y: 0, width: 1280, height: 800 });
    t.computer.displaysChanged();
    expect(panel?.boxes.at(-1)).toEqual({ x: 2164, y: 564, width: 380, height: 220 });
    // Its screen left. The questions stay where a person can see them, until the session moves.
    t.state.displays = [DISPLAY];
    t.computer.displaysChanged();
    await t.live({ displayId: '1' });
    expect(panel?.boxes.at(-1)).toEqual({ x: 884, y: 564, width: 380, height: 220 });
    expect(panel?.closed).toBe(false);
  });

  it('a changed screen is told while a session lives', async () => {
    const t = computerRig();
    t.computer.displaysChanged();
    expect(t.toCore).toEqual([]);
    await t.live();
    t.computer.displaysChanged();
    expect(t.toCore.at(-1)).toEqual({ message: { type: 'computer.displaysChanged' } });
    t.state.displays = [{ ...DISPLAY, id: '2' }];
    await expect(t.live({ sessionId: OTHER })).rejects.toMatchObject({ code: 'computer.ended' });
  });
});
