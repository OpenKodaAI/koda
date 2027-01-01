import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { mainWindow, rpc, supervisor } from './launch';

/** Intercept only native button clicks. Both quit requests traverse the real desktop gate. */
export async function keepInBackground(app: ElectronApplication, page: Page, runId: string) {
  const settings = await rpc<{ workspace: { confirmClose: boolean } }>(app, 'settings.all');
  expect(settings.workspace.confirmClose).toBe(true);
  const before = await supervisor(app);
  const probe = await app.evaluateHandle(({ BrowserWindow, dialog }) => {
    const original = dialog.showMessageBox;
    const prompts: { buttons?: string[]; cancelId?: number }[] = [];
    dialog.showMessageBox = async (
      ...args: [Electron.MessageBoxOptions] | [Electron.BaseWindow, Electron.MessageBoxOptions]
    ) => {
      const prompt = args.length === 1 ? args[0] : args[1];
      prompts.push({ buttons: prompt.buttons, cancelId: prompt.cancelId });
      return { response: prompts.length === 1 ? 2 : 1, checkboxChecked: false };
    };
    return {
      snapshot: () => ({ prompts, windows: BrowserWindow.getAllWindows().length }),
      restore: () => {
        dialog.showMessageBox = original;
      },
    };
  });
  const snapshot = () => probe.evaluate((q) => q.snapshot());
  const state = () => rpc<{ state: string }>(app, 'runs.get', { id: runId });
  try {
    await page.evaluate(() => window.koda?.quit());
    await expect.poll(async () => (await snapshot()).prompts.length).toBe(1);
    const { prompts, windows } = await snapshot();
    const labels = (await app.evaluate(({ app }) => app.getLocale().toLowerCase().startsWith('pt')))
      ? ['Parar agentes e sair', 'Manter em segundo plano', 'Cancelar']
      : ['Stop agents and quit', 'Keep running in background', 'Cancel'];
    const prompt = { buttons: labels, cancelId: 2 };
    expect(prompts).toEqual([prompt]);
    expect(windows).toBe(1);
    expect((await state()).state).toBe('running');

    // Cmd+Q reaches the same before-quit handler. There must still be a Core with no windows.
    await app.evaluate(({ app }) => app.quit());
    await expect.poll(snapshot).toEqual({ prompts: [prompt, prompt], windows: 0 });
    expect(await supervisor(app)).toEqual(before);
    expect((await state()).state).toBe('running');
  } finally {
    await probe.evaluate((q) => q.restore());
    await probe.dispose();
  }
}

/** Close the last window via the OS path, leaving the quit gate and deferred answers installed. */
export async function closeWindow(app: ElectronApplication, page: Page) {
  const closed = page.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await closed;
}

export async function quitAfterResetHold(app: ElectronApplication, page: Page, id: string) {
  const run = () => rpc<{ state: string; holdUntil: string | null }>(app, 'runs.get', { id });
  const heldRuns = () =>
    app.evaluate(
      () =>
        (globalThis as { kodaSupervisor?: { activity?: { heldRuns: number } } }).kodaSupervisor
          ?.activity?.heldRuns,
    );
  await expect.poll(run).toMatchObject({ state: 'held', holdReason: 'usage-limit' });
  const hold = await run();
  expect(Date.parse(hold.holdUntil ?? '')).toBeGreaterThan(Date.now());
  await expect.poll(heldRuns).toBe(1);
  const before = await supervisor(app);
  await closeWindow(app, page);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);
  expect(await supervisor(app)).toEqual(before);
  expect(await run()).toMatchObject({ state: 'held', holdUntil: hold.holdUntil });

  await rpc(app, 'runs.stop', { runId: id });
  await expect.poll(heldRuns).toBe(0);
  await app.evaluate(({ app }) => app.emit('activate'));
  const reopened = await mainWindow(app);
  const exit = process.platform === 'darwin' ? undefined : app.waitForEvent('close');
  await closeWindow(app, reopened);
  if (exit) await exit;
  else expect(await supervisor(app)).toEqual(before);
}
