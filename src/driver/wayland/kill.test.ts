import { once } from 'node:events';
import type { MessagePort } from 'node:worker_threads';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { removeDriver, script, waylandDesktop } from '../../../test/fixtures/wayland-desktop';

afterAll(removeDriver);

/** The driver process with a session, as the Core has it. */
async function holding() {
  const desk = await waylandDesktop(script());
  onTestFinished(desk.stop);
  let port: MessagePort | undefined;
  desk.onPort((_epoch, given) => (port = given));
  await desk.drivers.start();
  let id = 0;
  const ask = async (request: object) => {
    id += 1;
    port?.postMessage({ id, ...request });
    const [reply] = (await once(port as MessagePort, 'message')) as [{ ok: boolean }];
    return reply;
  };
  expect(await ask({ op: 'open', backend: 'wayland-portal' })).toMatchObject({
    ok: true,
    value: { restoreToken: 'token-2', stream: { widthPx: 1536, heightPx: 864, displayId: '0,0' } },
  });
  const pressed = { op: 'down', at: { x: 5, y: 6 }, button: 'left' };
  expect(await ask(pressed)).toMatchObject({ ok: true });
  expect(desk.portal?.events.at(-1)).toEqual(['PointerButton', 272, 1]);
  expect(desk.portal?.sessions.size).toBe(1);
  return { desk, ask };
}

// The session bus is a program of Linux.
describe.runIf(process.platform === 'linux')('a driver that main kills', () => {
  it.each([false, true])(
    'takes its portal session with it (hanging: %s)',
    async (hangs) => {
      const { desk } = await holding();
      const [driver] = desk.children;
      if (hangs) process.kill(driver?.pid ?? 0, 'SIGSTOP');
      const before = desk.portal?.asked.length;
      await desk.drivers.stop();
      // The end of the session lets the button go: the portal sees the end of the connection.
      await expect.poll(() => desk.portal?.sessions.size).toBe(0);
      expect(driver?.signalCode).toBe('SIGKILL');
      // The fresh driver said that nothing is held, and asked the person nothing.
      expect(desk.children).toHaveLength(2);
      expect(desk.portal?.asked).toHaveLength(before ?? 0);
      expect(desk.said).toEqual([]);
    },
    60_000,
  );

  it('lets go by itself when the session ends', async () => {
    const { desk } = await holding();
    await desk.drivers.retire();
    expect(desk.portal?.events.at(-1)).toEqual(['PointerButton', 272, 0]);
    await expect.poll(() => desk.portal?.sessions.size).toBe(0);
    expect(desk.children).toHaveLength(1);
  }, 60_000);

  it('opens no X server beside the compositor', async () => {
    const desk = await waylandDesktop(null);
    onTestFinished(desk.stop);
    let port: MessagePort | undefined;
    desk.onPort((_epoch, given) => (port = given));
    await desk.drivers.start();
    for (const [i, backend] of ['robotjs', 'wayland-portal'].entries()) {
      port?.postMessage({ id: i + 1, op: 'open', backend });
      const [reply] = (await once(port as MessagePort, 'message')) as [unknown];
      expect(reply).toEqual({ id: i + 1, ok: false, code: 'computer.unsupported' });
    }
    expect(await desk.drivers.selfTest()).toBe(false);
  }, 60_000);
});
